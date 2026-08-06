// App-level tests for a dirty More actions dialog whose action disappears
// while the user is typing, and for a record that stops being visible while
// a form on the evaluation page is dirty (build slice 4, sub-slice 4c, area
// C7): the dialog kept mounted, its read-only "no longer available" state with
// the reason from the server's message or the latest timeline entry, the
// typed values in a PreservedText block (Copy text, Dismiss), the page mode
// frozen and the record column showing the latest record while the block
// shows, `pageModeFor` applied on Dismiss, the record guard in place of the
// record column on a `revoked` ref while dirty, and the forced-navigation
// rule when nothing is dirty or when the user leaves.
//
// Staged under tests/_pending/unit/evaluation/; the 4c pre-flight moves it
// unchanged to tests/unit/evaluation/, so the imports below are relative to
// that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md (When an
// action disappears while the user is typing; Results, Errors, and Conflicts:
// the 403 FORBIDDEN and 404 NOT_FOUND row; Loading and Read Failures: a
// `revoked` ref left to the shell's record guard), the shell-and-navigation
// design (Record no longer visible; Forced navigation), the data-platform
// design (Live updates: a `revoked` ref evicts the record and closes any open
// view with a notice) and the design-system design (PreservedText), with
// decisions G58, G59 and G86 of docs/research/slice4/decisions-4.md.
//
// Surfaces:
//   - the Administrator's Delete draft dialog on a QAS's never-submitted
//     draft (read mode, `allowedActions: ['deleteDraft']`; the dialog is
//     dirty once the reason is typed), through
//     tests/helpers/ui/evaluation-projections.js openEvaluationPage, whose
//     `replaceRecord` and `revoke` send the live change refs;
//   - the QAS's own overdue draft in `score` mode, whose Delete draft dialog
//     shows the breach fields (area C2): typing the explanation makes it
//     dirty, and the page mode of the latest record (`read` once the draft
//     was submitted elsewhere) differs from the shown one, so the frozen page
//     mode and the Dismiss switch can be seen. It runs through
//     tests/unit/helpers/scoring-fixtures.js openScoringForm.
//
// Bootstrap breach categories: both harnesses build their bootstrap with
// bootstrapWithDirectory; this file wraps that helper with vi.mock so the
// bootstrap carries the HAVEN breach categories of
// tests/helpers/server/sla-close-fixtures.js, as the sibling area C2 tests do.
//
// DOM contract beyond the harnesses (shared with the sibling 4c tests):
//   - More actions is the header button "More actions"; its menu item
//     "Delete draft" opens a dialog (role dialog or alertdialog) holding a
//     field labelled "Reason" (Administrator) and the confirm button
//     "Delete draft"; breach fields are the combobox "Breach category" and
//     the field "Explanation" (src/evaluation/BreachFields.jsx);
//   - the preserved-text state reads "Delete draft is no longer available:
//     {reason}." with UI-DS PreservedText ("Copy text", "Dismiss");
//   - the record guard message is "This record is no longer available to
//     you"; the forced-navigation dialog reads "{reason}. Your unsaved work
//     cannot be sent from here."; a forced move with no dirty form shows a
//     toast whose close button is "Dismiss notification";
//   - score mode is present while the scoring form root (scoringFormRoot of
//     scoring-fixtures.js) is on the page.
//
// Not covered here, with the reason:
//   - the action panels named alongside the dialogs in UI-PAGE-KEEP-001 to
//     005 ship in slices 5 and 6, which close the panel half;
//   - the `meta.missing` trigger of DATA-LIVE-024 belongs to list and
//     notification reads, not to an open record; the read-page half (a
//     `revoked` ref with nothing dirty) is the slice-3 record guard test
//     (tests/unit/evaluation/PageBanners.test.jsx); this file covers the
//     editing half;
//   - a re-authentication that changed access (UI-PAGE-KEEP-001's cause list)
//     is exercised in session-failures.test.jsx (UI-PAGE-ERR-035).
//
// Times: fake timers at START_ISO (Thursday 2026-10-08 12:00 EDT). Vitest
// project 'ui' (jsdom). Test data only: every name, MRN and ID is fictional.

import { act, cleanup, fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { STATUS_LABELS, TIMELINE_KIND_LABELS } from '../../../src/ui/labels.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { advance, replyError, START_ISO } from '../../helpers/server/boot-fake-api.js';
import { settle } from '../../helpers/server/signin-app-harness.js';
import {
  activeAttemptOf,
  closeEvaluationPage,
  EVAL_ID,
  GUARD_MESSAGE,
  mainRegion,
  openEvaluationPage,
  ownDraft,
  pageHeader,
  PEOPLE,
  recordColumn,
  squash,
  storedAttempt,
  stubClipboard,
  submittedForReview,
  TEXT,
} from '../../helpers/ui/evaluation-projections.js';
import { closeScoringForm, neverSubmittedDraft, openScoringForm, scoringFormRoot } from '../helpers/scoring-fixtures.js';

vi.mock('../../helpers/ui/work-item-fixtures.js', async (importOriginal) => {
  const actual = await importOriginal();
  const { CATEGORY: C } = await import('../../helpers/server/sla-close-fixtures.js');
  return {
    ...actual,
    bootstrapWithDirectory(...args) {
      const body = actual.bootstrapWithDirectory(...args);
      body.data.breachCategories = [C.workload, C.awaitingInformation, C.other].map((c) => ({ ...c }));
      return body;
    },
  };
});

vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit: renderApp
// re-imports the App after vi.resetModules, which then reuses the transformed modules.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const DELETE = 'Delete draft';
const ACTION_PATH = `/api/evaluations/${EVAL_ID}/actions/deleteDraft`;
const RECORD_HASH = `#/evaluations/${EVAL_ID}`;
const NO_LONGER = `${DELETE} is no longer available:`;
const FORCED_DIALOG_TEXT = 'Your unsaved work cannot be sent from here';
const EXPLANATION = 'Queue volume exceeded capacity for the day.';
const FORBIDDEN_MESSAGE = 'You no longer have access to this evaluation.';
const T0 = Date.parse(START_ISO);
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const iso = (ms) => new Date(ms).toISOString();

let user;
let clipboard;

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  clipboard?.restore();
  clipboard = undefined;
  closeEvaluationPage();
  closeScoringForm();
  cleanup();
  user = undefined;
});

// ---------------------------------------------------------------------------
// Fixtures

/** The QAS's never-submitted draft as an Administrator reads it: read mode, Delete draft allowed. */
function adminDraft(overrides = {}) {
  return ownDraft({ allowedActions: ['deleteDraft'], ...overrides });
}

/** A timeline entry (EVAL design, Evaluation Timeline Data) by a directory user. */
function entry(key, atIso, kind, person, fields = {}) {
  return {
    key: `test:${key}:${kind}`,
    atIso,
    kind,
    actorUserId: person.id,
    actorRole: person.role,
    actorNameSnapshot: person.name,
    reason: null,
    stageType: null,
    attemptId: null,
    outcome: null,
    breachCategoryLabelSnapshot: null,
    versionNumber: null,
    statusAfter: 'draft',
    ...fields,
  };
}

/** 11:55 EDT today: the QAS submitted the draft from another tab. */
const SUBMITTED_AT_ISO = '2026-10-08T15:55:00.000Z';

/**
 * The record after the QAS submitted it elsewhere (version 8, no actions for
 * the reader). The Administrator's earlier SLA reassignment comes first, so
 * the latest entry is the QAS's submission.
 */
function submittedElsewhere() {
  return submittedForReview({
    version: 8,
    allowedActions: [],
    timeline: [
      entry('a', '2026-10-01T17:00:00.000Z', 'created', PEOPLE.qas),
      entry('b', '2026-10-08T14:00:00.000Z', 'sla_reassigned', PEOPLE.administrator, { stageType: 'qas_submission', reason: 'Covering for leave.' }),
      entry('c', SUBMITTED_AT_ISO, 'submitted', PEOPLE.qas, { versionNumber: 1, statusAfter: 'submitted' }),
    ],
  });
}

/** The QAS's own draft whose open QAS Submission attempt was due an hour ago. */
function overdueOwnDraft() {
  const deadlineMs = T0 - HOUR;
  const stored = storedAttempt({
    n: 1,
    stageType: 'qas_submission',
    owner: PEOPLE.qas,
    startedAtIso: iso(deadlineMs - 9 * HOUR),
    dueSoonAtIso: iso(deadlineMs - 30 * MINUTE),
    deadlineIso: iso(deadlineMs),
    followUpAtIso: iso(deadlineMs + 24 * HOUR),
  });
  return neverSubmittedDraft({ slaAttempts: [stored], activeAttempt: activeAttemptOf(stored) });
}

// ---------------------------------------------------------------------------
// Harness

async function openAsAdministrator(record = adminDraft()) {
  const page = await openEvaluationPage({ role: 'administrator', records: [record] });
  user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
  // Testing Library's async wrapper advances fake timers only through a `jest` global (as openScoringForm installs it).
  vi.stubGlobal('jest', { advanceTimersByTime: (ms) => vi.advanceTimersByTime(ms) });
  return page;
}

function dialogs() {
  return [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')];
}

/** The Delete draft dialog: the open dialog whose text holds "Delete draft" and that holds no other dialog. */
function deleteDialog() {
  const hits = dialogs().filter((d) => (d.textContent ?? '').includes(DELETE));
  return hits.find((d) => !hits.some((other) => other !== d && d.contains(other))) ?? null;
}

function isDisabled(element) {
  return Boolean(element?.disabled) || element?.getAttribute('aria-disabled') === 'true';
}

async function openDeleteDraft() {
  const trigger = screen.getByRole('button', { name: /More actions/i });
  trigger.focus();
  await user.keyboard('{Enter}');
  await settle(10);
  await user.click(screen.getByRole('menuitem', { name: DELETE }));
  await settle(20);
  const dialog = deleteDialog();
  expect(dialog, 'the Delete draft dialog').not.toBeNull();
  return dialog;
}

/** Open the Administrator's dialog and type the reason: a dirty registered form. */
async function openDirtyDialog() {
  const dialog = await openDeleteDraft();
  await user.type(within(dialog).getByLabelText(/^Reason/i), TEXT.deleteReason);
  return dialog;
}

/**
 * The PreservedText blocks on screen: each "Copy text" button's nearest ancestor that also holds "Dismiss" and
 * text beyond its controls (UI-DS PreservedText puts Copy text and Dismiss in one row below the text).
 */
function preservedBlocks() {
  const holdsDismiss = (node) => [...node.querySelectorAll('button')].some((x) => x.textContent.trim() === 'Dismiss');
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
  return preservedBlocks().find((block) => (block.textContent ?? '').includes(text)) ?? null;
}

async function dismiss(block) {
  const button = [...block.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Dismiss');
  fireEvent.click(button);
  await settle(40);
}

/** Text with every run of whitespace (including the narrow no-break space Intl puts before AM/PM) as one space. */
function plain(text) {
  return String(text ?? '').replace(/[\s  ]+/g, ' ').trim();
}

/** The "{label} is no longer available: {reason}." sentence on the page, or null. */
function noLongerSentence() {
  const text = plain(document.body.textContent);
  const at = text.indexOf(NO_LONGER);
  if (at < 0) return null;
  const end = text.indexOf('.', at + NO_LONGER.length);
  return text.slice(at, end < 0 ? undefined : end + 1);
}

function bodyHas(text) {
  return squash(document.body.textContent).includes(squash(text));
}

// ---------------------------------------------------------------------------
// The action disappears while the dialog is dirty

describe('a dirty More actions dialog whose action leaves allowedActions', () => {
  // @spec UI-PAGE-KEEP-001, UI-PAGE-KEEP-002
  it('stays mounted after a live update and switches to the read-only "no longer available" state', async () => {
    const page = await openAsAdministrator();
    await openDirtyDialog();

    await page.replaceRecord(submittedElsewhere());

    const dialog = deleteDialog();
    expect(dialog, 'the dialog is still mounted').not.toBeNull();
    expect(noLongerSentence(), 'the no-longer-available state').not.toBeNull();
    const field = within(dialog).queryByLabelText(/^Reason/i);
    expect(field === null || field.readOnly || field.disabled, 'the reason is no longer editable').toBe(true);
    const confirm = within(dialog).queryByRole('button', { name: /^Delete draft$/, hidden: true });
    expect(confirm === null || isDisabled(confirm), 'the action cannot be sent').toBe(true);
    expect(page.fake.requestsTo('POST', ACTION_PATH)).toHaveLength(0);
  });

  // @spec UI-PAGE-KEEP-001
  it('closes a clean dialog at once when its action leaves allowedActions, with no preserved text', async () => {
    const page = await openAsAdministrator();
    await openDeleteDraft();

    await page.replaceRecord(submittedElsewhere());

    expect(deleteDialog(), 'a clean dialog does not stay').toBeNull();
    expect(noLongerSentence()).toBeNull();
    expect(preservedBlocks()).toHaveLength(0);
  });

  // @spec UI-PAGE-KEEP-003
  it('shows the typed reason in a PreservedText block whose Copy text copies it and whose Dismiss is offered', async () => {
    const page = await openAsAdministrator();
    // After the page opens: userEvent.setup() in openAsAdministrator replaces navigator.clipboard with its own stub.
    clipboard = stubClipboard();
    await openDirtyDialog();

    await page.replaceRecord(submittedElsewhere());

    const block = preservedBlockWith(TEXT.deleteReason);
    expect(block, 'the PreservedText block with the typed reason').not.toBeNull();
    const buttons = [...block.querySelectorAll('button')].map((b) => b.textContent.trim());
    expect(buttons).toEqual(expect.arrayContaining(['Copy text', 'Dismiss']));

    fireEvent.click([...block.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Copy text'));
    await settle(10);
    expect(clipboard.writeText).toHaveBeenCalledTimes(1);
    expect(clipboard.writeText.mock.calls[0][0]).toContain(TEXT.deleteReason);
  });

  // @spec UI-PAGE-KEEP-004
  it("takes the reason from the response's error.message when a server response removed the action", async () => {
    const page = await openAsAdministrator();
    page.fake.on('POST', ACTION_PATH, replyError(403, 'FORBIDDEN', FORBIDDEN_MESSAGE));
    const dialog = await openDirtyDialog();

    await user.click(within(dialog).getByRole('button', { name: /^Delete draft$/ }));
    await settle(60);

    expect(noLongerSentence()).toBe(`${NO_LONGER} ${FORBIDDEN_MESSAGE}`);
    expect(preservedBlockWith(TEXT.deleteReason)).not.toBeNull();
  });

  // @spec UI-PAGE-KEEP-005
  it('takes the reason from the latest timeline entry when a live update removed the action', async () => {
    const page = await openAsAdministrator();
    await openDirtyDialog();

    await page.replaceRecord(submittedElsewhere());

    const sentence = noLongerSentence();
    expect(sentence).not.toBeNull();
    const reason = sentence.slice(NO_LONGER.length);
    expect(reason, 'the actor of the latest entry').toContain(PEOPLE.qas.name);
    expect(reason, 'the time of the latest entry').toContain('11:55');
    expect(reason, 'not an earlier entry').not.toContain(PEOPLE.administrator.name);
  });

  // @spec UI-PAGE-KEEP-007
  it('shows the latest record in the record column while the PreservedText block is on screen', async () => {
    const page = await openAsAdministrator();
    await openDirtyDialog();
    const statusShown = (status) => [STATUS_LABELS[status].long, STATUS_LABELS[status].short].some((t) => squash(pageHeader()?.textContent).includes(squash(t)));
    expect(statusShown('draft')).toBe(true);

    await page.replaceRecord(submittedElsewhere());

    expect(preservedBlockWith(TEXT.deleteReason)).not.toBeNull();
    expect(statusShown('submitted'), 'the header shows the latest status').toBe(true);
    expect(statusShown('draft')).toBe(false);
    expect(squash(document.getElementById('timeline')?.textContent), 'the latest timeline').toContain(squash(TIMELINE_KIND_LABELS.submitted));
    // The record column itself reads the latest record: its counting state is the submitted one.
    const column = recordColumn();
    expect(column, 'the record column').not.toBeNull();
    expect(squash(column.textContent)).toContain(squash('Not counted yet: awaiting QA Lead validation'));
    expect(squash(column.textContent)).not.toContain(squash('Not counted (draft)'));
  });
});

// ---------------------------------------------------------------------------
// The page mode while the block is on screen (QAS, score mode)

describe('the page mode around a PreservedText block from a lost action', () => {
  async function openOverdueDialogDirty() {
    const draft = overdueOwnDraft();
    const form = await openScoringForm({ hash: `#/evaluations/${draft.id}`, records: [draft] });
    user = form.user;
    expect(scoringFormRoot(), 'score mode on the own draft').not.toBeNull();
    const dialog = await openDeleteDraft();
    const explanation = within(dialog).getByLabelText(/^Explanation/i);
    await user.type(explanation, EXPLANATION);
    return form;
  }

  // @spec UI-PAGE-KEEP-006
  it('keeps the page mode while the block is shown, although the latest record reads in another mode', async () => {
    const form = await openOverdueDialogDirty();

    await form.replaceRecord(submittedElsewhere());

    expect(preservedBlockWith(EXPLANATION), 'the typed explanation preserved').not.toBeNull();
    expect(scoringFormRoot(), 'still score mode').not.toBeNull();
    await act(async () => {
      await advance(60 * 1000);
    });
    expect(scoringFormRoot(), 'still score mode a minute later').not.toBeNull();
    expect(preservedBlockWith(EXPLANATION)).not.toBeNull();
  });

  // @spec UI-PAGE-KEEP-008
  it('applies pageModeFor to the latest record when the user dismisses the block', async () => {
    const form = await openOverdueDialogDirty();
    await form.replaceRecord(submittedElsewhere());

    await dismiss(preservedBlockWith(EXPLANATION));

    expect(preservedBlocks()).toHaveLength(0);
    expect(scoringFormRoot(), 'read mode for the submitted record').toBeNull();
    expect(deleteDialog()).toBeNull();
    expect(window.location.hash.startsWith(`#/evaluations/${EVAL_ID}`)).toBe(true);
  });

  // @spec UI-PAGE-KEEP-008
  it("closes the Administrator's dialog on Dismiss, leaving the read layout of the latest record", async () => {
    const page = await openAsAdministrator();
    await openDirtyDialog();
    await page.replaceRecord(submittedElsewhere());

    await dismiss(preservedBlockWith(TEXT.deleteReason));

    expect(deleteDialog()).toBeNull();
    expect(noLongerSentence()).toBeNull();
    expect(document.getElementById('summary'), 'the read layout').not.toBeNull();
  });
});

// ---------------------------------------------------------------------------
// The record stops being visible

describe('a revoked record on the evaluation page', () => {
  // @spec UI-PAGE-KEEP-009, DATA-LIVE-024
  it('keeps the user on the page with the record guard in place of the record column and the PreservedText block while the dialog is dirty', async () => {
    const page = await openAsAdministrator();
    await openDirtyDialog();

    await page.revoke(EVAL_ID);

    expect(window.location.hash).toBe(RECORD_HASH);
    expect(squash(mainRegion().textContent)).toContain(squash(GUARD_MESSAGE));
    expect(document.getElementById('summary'), 'the record column is closed').toBeNull();
    expect(preservedBlockWith(TEXT.deleteReason)).not.toBeNull();
    expect(bodyHas(FORCED_DIALOG_TEXT), 'no forced-navigation dialog').toBe(false);

    await act(async () => {
      await advance(60 * 1000);
    });
    expect(preservedBlockWith(TEXT.deleteReason), 'kept until the user dismisses it').not.toBeNull();
    expect(window.location.hash).toBe(RECORD_HASH);

    await dismiss(preservedBlockWith(TEXT.deleteReason));
    expect(preservedBlocks()).toHaveLength(0);
    expect(squash(mainRegion().textContent)).toContain(squash(GUARD_MESSAGE));
  });

  // @spec UI-PAGE-KEEP-009, DATA-LIVE-024
  it('closes the record column into the record guard, keeping the PreservedText block, when the full-projection refetch after an updated ref answers 403 FORBIDDEN', async () => {
    const record = adminDraft();
    const page = await openAsAdministrator(record);
    await openDirtyDialog();

    // Every read of the record now answers 403 (the live client's refetch and the page's own).
    const forbidden = replyError(403, 'FORBIDDEN', 'You do not have access to this evaluation.');
    page.server.queues.set(EVAL_ID, [forbidden, forbidden, forbidden, forbidden]);
    await page.replaceRecord({ ...record, version: record.version + 1 });

    expect(window.location.hash).toBe(RECORD_HASH);
    expect(squash(mainRegion().textContent)).toContain(squash(GUARD_MESSAGE));
    expect(document.getElementById('summary'), 'the record column is closed').toBeNull();
    expect(preservedBlockWith(TEXT.deleteReason)).not.toBeNull();
  });

  // @spec DATA-LIVE-024
  it('does not show the evicted record again from the cache once it is revoked', async () => {
    const page = await openAsAdministrator();
    await openDirtyDialog();
    await page.revoke(EVAL_ID);
    const readsBefore = page.recordRequests().length;

    await dismiss(preservedBlockWith(TEXT.deleteReason));
    await page.navigateTo('#/work');
    await page.navigateTo(RECORD_HASH);

    // Coming back reads the server again (404 now) instead of drawing the evicted copy.
    expect(page.recordRequests().length).toBeGreaterThan(readsBefore);
    expect(document.getElementById('summary')).toBeNull();
    expect(squash(mainRegion().textContent)).toContain(squash(GUARD_MESSAGE));
  });

  // @spec UI-PAGE-KEEP-010
  it('moves the user through the forced navigation when the record is revoked while the open dialog is clean', async () => {
    const page = await openAsAdministrator();
    await openDeleteDraft();

    await page.revoke(EVAL_ID);

    expect(preservedBlocks()).toHaveLength(0);
    expect(deleteDialog()).toBeNull();
    expect(bodyHas(FORCED_DIALOG_TEXT)).toBe(false);
    expect(squash(mainRegion().textContent)).toContain(squash(GUARD_MESSAGE));
    expect(screen.getAllByRole('button', { name: 'Dismiss notification' }).length, 'the toast giving the reason').toBeGreaterThan(0);
  });

  // @spec UI-PAGE-KEEP-010, UI-NAV-FORCED-002
  it('leaving a revoked record while the dialog still holds its typed reason shows the forced-navigation dialog, not the unsaved-changes prompt', async () => {
    const page = await openAsAdministrator();
    await openDirtyDialog();
    await page.revoke(EVAL_ID);
    expect(preservedBlockWith(TEXT.deleteReason), 'the text is kept in place').not.toBeNull();

    await page.navigateTo('#/work');

    expect(bodyHas('Leave without saving?')).toBe(false);
    expect(bodyHas(FORCED_DIALOG_TEXT), 'the forced-navigation dialog').toBe(true);
    const forced = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].find((d) => squash(d.textContent).includes(squash(FORCED_DIALOG_TEXT)));
    expect(within(forced).queryByRole('button', { name: 'Stay' })).toBeNull();
    expect(within(forced).getAllByRole('button', { name: 'Continue' })).toHaveLength(1);
  });

  // @spec UI-PAGE-KEEP-010
  it('lets the user leave a page whose record is no longer visible through the forced-navigation rule, without the unsaved-changes prompt', async () => {
    const page = await openAsAdministrator();
    await openDirtyDialog();
    await page.revoke(EVAL_ID);
    await dismiss(preservedBlockWith(TEXT.deleteReason));

    await page.navigateTo('#/work');

    expect(bodyHas('Leave without saving?')).toBe(false);
    expect(window.location.hash).toBe('#/work');
    expect(squash(mainRegion().textContent)).not.toContain(squash(GUARD_MESSAGE));
  });
});
