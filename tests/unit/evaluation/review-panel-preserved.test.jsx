// App-level tests for a dirty review decision panel whose action disappears
// while the QA Lead is typing, for a clean panel that switches mode at once,
// and for the panel's (and the rework scoring form's) registration with the
// unsaved-changes guard (build slice 5, sub-slice 5b, area A5): the panel
// kept mounted, its read-only "no longer available" state with the reason
// from the server's message or the latest timeline entry, the typed values
// in a PreservedText block (Copy text, Dismiss), `pageModeFor` applied at
// once when the panel is clean, and the unsaved-changes dialog before a
// non-forced move away from a dirty panel or a dirty rework form.
//
// These are the panel halves of the rules the slice-4 More actions dialog
// tests (tests/unit/evaluation/preserved-text.test.jsx) cover for the
// dialogs; this file follows their harness and DOM contract.
//
// Staged under tests/_pending/unit/evaluation/; the 5b pre-flight moves it
// unchanged to tests/unit/evaluation/, so the imports below are relative to
// that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md (When an
// action disappears while the user is typing; Results, Errors, and Conflicts:
// the 403 NOT_CURRENT_OWNER, 403 FORBIDDEN and 404 NOT_FOUND rows; Action
// Panels: panels are registered with the unsaved-changes guard), the
// shell-and-navigation design (Unsaved-Changes Guard: registered forms,
// including the QA Lead decision panel and rework scoring) and the
// design-system design (PreservedText), with decision G100 of
// docs/research/slice5/decisions-5.md and G58, G59 and G86 of
// docs/research/slice4/decisions-4.md.
//
// Surfaces:
//   - the review decision panel (src/evaluation/panels/ReviewPanel.jsx
//     through src/evaluation/ActionPanel.jsx) on a submitted High-severity
//     record read by the QA Lead (`review` mode), through
//     tests/helpers/ui/evaluation-projections.js openEvaluationPage, whose
//     `replaceRecord` sends the live change ref; the panel is dirty once the
//     QA Lead has chosen Close, not escalated and typed the Comment, and
//     clean while no action is chosen (several actions, no preselection);
//   - the rework scoring form (src/scoring/ScoringForm.jsx in `score` mode on
//     a returned record for its assigned QAS), through
//     tests/unit/helpers/scoring-fixtures.js openScoringForm.
//
// DOM contract (shared with the sibling 5b tests):
//   - the panel is the `data-shortcut-region` root holding the h2 "Review
//     decision"; action cards are radios named from ACTION_LABELS; the
//     Close, not escalated comment is a Textarea labelled "Comment"; the
//     primary button is named by the chosen action's label;
//   - the preserved-text state reads "Close, not escalated is no longer
//     available: {reason}." with UI-DS PreservedText ("Copy text",
//     "Dismiss");
//   - the unsaved-changes dialog reads "Leave without saving?" with Stay.
//
// Not covered here, with the reason:
//   - the INVALID_TRANSITION reason ("{actor} {action} at {time}" from the
//     refetched record) is UI-PAGE-ERR-025, tested in 5b A4
//     (review-panel-conflicts.test.jsx);
//   - a re-authentication that changed access (UI-PAGE-KEEP-001's cause
//     list) is exercised in review-panel-session.test.jsx (UI-PAGE-ERR-035);
//   - the other forms UI-NAV-DIRTY-003 lists (coaching form and verification
//     panel in slice 6, recurrence case dialogs, reassignment, reopen and
//     correction dialogs, the Report Builder, governance proposals and the
//     sheets) register in their own slices; the new evaluation form and the
//     Delete draft and Restore dialogs are the slice-4 tests.
//
// Times: fake timers at START_ISO (Thursday 2026-10-08 12:00 EDT). Vitest
// project 'ui' (jsdom). Test data only: every name, MRN and ID is fictional.

import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { SHORTCUT_REGION_ATTR } from '../../../src/shell/shortcuts.js';
import { ACTION_LABELS } from '../../../src/ui/labels.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { replyError } from '../../helpers/server/boot-fake-api.js';
import { settle } from '../../helpers/server/signin-app-harness.js';
import {
  activeAttemptOf,
  closedRecord,
  closeEvaluationPage,
  EVAL_ID,
  openEvaluationPage,
  PEOPLE,
  squash,
  storedAttempt,
  stubClipboard,
  submittedForReview,
  TEXT,
} from '../../helpers/ui/evaluation-projections.js';
import { DIRECTORY_USERS } from '../../helpers/ui/work-item-fixtures.js';
import { closeScoringForm, guardDialog, neverSubmittedDraft, openScoringForm, rate, scoringFormRoot } from '../helpers/scoring-fixtures.js';

vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit: renderApp
// re-imports the App after vi.resetModules, which then reuses the transformed modules.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const CLOSE = ACTION_LABELS.closeNotEscalated;
const ACTION_PATH = `/api/evaluations/${EVAL_ID}/actions/closeNotEscalated`;
const RECORD_HASH = `#/evaluations/${EVAL_ID}`;
const NO_LONGER = `${CLOSE} is no longer available:`;
const GUARD_TITLE = 'Leave without saving?';
const COMMENT = TEXT.notEscalatedComment;
const OTHER_LEAD = DIRECTORY_USERS.qaLeadTwo;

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

const BLANK_REQUIRES = Object.freeze({
  reason: false,
  comment: false,
  instructions: false,
  breach: false,
  duplicateAcknowledgement: false,
  nextStageOwner: false,
  returnReasonCodes: false,
});

function entry(action, requires = {}, minLength = null) {
  return { action, requires: { ...BLANK_REQUIRES, ...requires }, minLength };
}

const REVIEW_ENTRIES = () => [
  entry('closeNotEscalated', { comment: true }, 10),
  entry('returnForRework', { reason: true, returnReasonCodes: true }),
  entry('assignToOperations', { instructions: true }),
];

/** The QAS Submission attempt, completed on Oct 2. */
function submissionDone() {
  return storedAttempt({
    n: 1,
    stageType: 'qas_submission',
    owner: PEOPLE.qas,
    startedAtIso: '2026-10-02T13:00:00.000Z',
    dueSoonAtIso: '2026-10-02T17:30:00.000Z',
    deadlineIso: '2026-10-02T22:00:00.000Z',
    followUpAtIso: '2026-10-02T23:00:00.000Z',
    closedAtIso: '2026-10-02T17:00:00.000Z',
  });
}

/** A submitted record awaiting QA Lead review, its open review attempt High. */
function reviewRecord({ version = 7, allowedActions = REVIEW_ENTRIES(), ...overrides } = {}) {
  const review = { ...storedAttempt({ n: 2, stageType: 'qa_lead_review', owner: null }), effectiveSeveritySnapshot: 'high' };
  return submittedForReview({
    version,
    slaAttempts: [submissionDone(), review],
    activeAttempt: activeAttemptOf(review),
    allowedActions,
    returnReasonOptions: [
      { code: 'rating_too_high', label: 'Rating too high' },
      { code: 'evidence_missing', label: 'Evidence missing' },
    ],
    ...overrides,
  });
}

/** A timeline entry (EVAL design, Evaluation Timeline Data) by a directory user. */
function timelineEntry(key, atIso, kind, person, fields = {}) {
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
    statusAfter: 'submitted',
    ...fields,
  };
}

/** 11:55 EDT today: another QA Lead closed the evaluation. */
const CLOSED_AT_ISO = '2026-10-08T15:55:00.000Z';

/**
 * The record after another QA Lead closed it (version 8, nothing left for this reader). The QAS's
 * creation and submission come first, so the latest entry is the other QA Lead's closure.
 */
function closedByOtherLead() {
  return closedRecord({
    version: 8,
    allowedActions: [],
    closedAtIso: CLOSED_AT_ISO,
    timeline: [
      timelineEntry('a', '2026-10-01T17:00:00.000Z', 'created', PEOPLE.qas, { statusAfter: 'draft' }),
      timelineEntry('b', '2026-10-02T17:00:00.000Z', 'submitted', PEOPLE.qas, { versionNumber: 1 }),
      timelineEntry('c', CLOSED_AT_ISO, 'closed_not_escalated', OTHER_LEAD, { statusAfter: 'closed' }),
    ],
  });
}

// ---------------------------------------------------------------------------
// Harness

async function openAsLead(record = reviewRecord()) {
  const page = await openEvaluationPage({ role: 'qa_lead', records: [record] });
  user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
  // Testing Library's async wrapper advances fake timers only through a `jest` global.
  vi.stubGlobal('jest', { advanceTimersByTime: (ms) => vi.advanceTimersByTime(ms) });
  return page;
}

/** The review decision panel: the `data-shortcut-region` root holding the h2 "Review decision", or null. */
function reviewPanel() {
  const heading = [...document.querySelectorAll('h2')].find((h) => squash(h.textContent) === squash('Review decision'));
  return heading?.closest(`[${SHORTCUT_REGION_ATTR}]`) ?? null;
}

function panelOrFail() {
  const panel = reviewPanel();
  expect(panel, 'the review decision panel').not.toBeNull();
  return panel;
}

function isDisabled(element) {
  return Boolean(element?.disabled) || element?.getAttribute('aria-disabled') === 'true';
}

/** Choose Close, not escalated and type the comment: a dirty registered form. */
async function makeDirty() {
  const panel = panelOrFail();
  await user.click(within(panel).getByRole('radio', { name: CLOSE }));
  await settle(20);
  await user.type(within(panel).getByLabelText(/^Comment/i), COMMENT);
  return panel;
}

/** The PreservedText blocks on screen (each "Copy text" button's block, which also holds "Dismiss"). */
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

/** Text with every run of whitespace (including the narrow no-break space Intl puts before AM/PM) as one space. */
function plain(text) {
  return String(text ?? '').replace(/[\s  ]+/g, ' ').trim();
}

/** The "{label} is no longer available: {reason}." sentence inside `root`, or null. */
function noLongerSentence(root = document.body) {
  const text = plain(root?.textContent);
  const at = text.indexOf(NO_LONGER);
  if (at < 0) return null;
  const end = text.indexOf('.', at + NO_LONGER.length);
  return text.slice(at, end < 0 ? undefined : end + 1);
}

function unsavedChangesDialog() {
  return [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].find((d) => (d.textContent ?? '').includes(GUARD_TITLE)) ?? null;
}

// ---------------------------------------------------------------------------
// The action disappears while the panel is dirty

describe('a dirty review panel whose action leaves allowedActions', () => {
  // @spec UI-PAGE-KEEP-001, UI-PAGE-KEEP-002
  it('stays mounted after a live update and switches to the read-only "no longer available" state', async () => {
    const page = await openAsLead();
    await makeDirty();

    await page.replaceRecord(closedByOtherLead());

    const panel = reviewPanel();
    expect(panel, 'the panel is still mounted').not.toBeNull();
    expect(noLongerSentence(panel), 'the no-longer-available state inside the panel').not.toBeNull();
    const field = within(panel).queryByLabelText(/^Comment/i);
    expect(field === null || field.readOnly || field.disabled, 'the comment is no longer editable').toBe(true);
    const send = within(panel).queryByRole('button', { name: new RegExp(`^${CLOSE}$`), hidden: true });
    expect(send === null || isDisabled(send), 'the action cannot be sent').toBe(true);
    expect(within(panel).queryAllByRole('radio', { hidden: true }).every((r) => isDisabled(r)), 'no action card can be chosen').toBe(true);
    expect(page.fake.requestsTo('POST', ACTION_PATH)).toHaveLength(0);
  });

  // @spec UI-PAGE-KEEP-003
  it('shows the typed comment in a PreservedText block whose Copy text copies it and whose Dismiss is offered', async () => {
    const page = await openAsLead();
    // After the page opens: userEvent.setup() in openAsLead replaces navigator.clipboard with its own stub.
    clipboard = stubClipboard();
    await makeDirty();

    await page.replaceRecord(closedByOtherLead());

    const block = preservedBlockWith(COMMENT);
    expect(block, 'the PreservedText block with the typed comment').not.toBeNull();
    const buttons = [...block.querySelectorAll('button')].map((b) => b.textContent.trim());
    expect(buttons).toEqual(expect.arrayContaining(['Copy text', 'Dismiss']));

    fireEvent.click([...block.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Copy text'));
    await settle(10);
    expect(clipboard.writeText).toHaveBeenCalledTimes(1);
    expect(clipboard.writeText.mock.calls[0][0]).toContain(COMMENT);
  });

  // @spec UI-PAGE-KEEP-001, UI-PAGE-KEEP-004
  it.each([
    ['403 NOT_CURRENT_OWNER', 403, 'NOT_CURRENT_OWNER', `${OTHER_LEAD.name} now owns this stage.`],
    ['403 FORBIDDEN', 403, 'FORBIDDEN', 'You no longer have access to this evaluation.'],
  ])("takes the reason from the response's error.message after %s", async (_label, status, code, message) => {
    const page = await openAsLead();
    page.fake.on('POST', ACTION_PATH, replyError(status, code, message));
    page.server.records.set(EVAL_ID, reviewRecord({ version: 8, allowedActions: [] }));
    const panel = await makeDirty();

    await user.click(within(panel).getByRole('button', { name: new RegExp(`^${CLOSE}$`) }));
    await settle(60);

    expect(noLongerSentence()).toBe(`${NO_LONGER} ${message}`);
    expect(preservedBlockWith(COMMENT), 'the panel stays with the typed comment').not.toBeNull();
    expect(page.fake.requestsTo('POST', ACTION_PATH)).toHaveLength(1);
  });

  // @spec UI-PAGE-KEEP-005
  it('takes the reason from the latest timeline entry when a live update removed the action', async () => {
    const page = await openAsLead();
    await makeDirty();

    await page.replaceRecord(closedByOtherLead());

    const sentence = noLongerSentence();
    expect(sentence).not.toBeNull();
    const reason = sentence.slice(NO_LONGER.length);
    expect(reason, 'the actor of the latest entry').toContain(OTHER_LEAD.name);
    expect(reason, 'the time of the latest entry').toContain('11:55');
    expect(reason, 'not an earlier entry').not.toContain(PEOPLE.qas.name);
  });
});

// ---------------------------------------------------------------------------
// A clean panel

describe('a clean review panel whose action leaves allowedActions', () => {
  // @spec UI-PAGE-KEEP-011
  it('applies pageModeFor to the latest record at once: the read layout, no panel and no preserved text', async () => {
    const page = await openAsLead();
    const panel = panelOrFail();
    expect(within(panel).queryAllByRole('radio').filter((r) => r.getAttribute('aria-checked') === 'true' || r.checked), 'no action chosen').toHaveLength(0);

    await page.replaceRecord(closedByOtherLead());

    expect(reviewPanel(), 'the review panel is gone').toBeNull();
    expect(noLongerSentence()).toBeNull();
    expect(preservedBlocks()).toHaveLength(0);
    expect(document.getElementById('summary'), 'the read layout of the closed record').not.toBeNull();
    expect(window.location.hash.startsWith(RECORD_HASH)).toBe(true);
  });

  // @spec UI-PAGE-KEEP-011
  it('applies pageModeFor at once when an action is chosen but nothing is typed', async () => {
    const page = await openAsLead();
    const panel = panelOrFail();
    await user.click(within(panel).getByRole('radio', { name: CLOSE }));
    await settle(20);
    expect(within(panel).getByLabelText(/^Comment/i)).toHaveValue('');

    await page.replaceRecord(closedByOtherLead());

    expect(reviewPanel(), 'the review panel is gone').toBeNull();
    expect(noLongerSentence()).toBeNull();
    expect(preservedBlocks()).toHaveLength(0);
    expect(unsavedChangesDialog(), 'no unsaved-changes dialog').toBeNull();
    expect(document.getElementById('summary'), 'the read layout of the closed record').not.toBeNull();
    expect(window.location.hash.startsWith(RECORD_HASH)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Registration with the unsaved-changes guard

describe('the review panel and the unsaved-changes guard', () => {
  // @spec UI-PAGE-PANEL-036, UI-NAV-DIRTY-003, UI-PAGE-PANEL-045
  it('holds a move away from a dirty panel with the unsaved-changes dialog, and Stay keeps the typed comment', async () => {
    const page = await openAsLead();
    await makeDirty();

    await page.navigateTo('#/work');

    const dialog = unsavedChangesDialog();
    expect(dialog, 'the unsaved-changes dialog').not.toBeNull();
    // The dialog names the record, the panel heading and the chosen action.
    expect(squash(dialog.textContent)).toContain(squash(`${EVAL_ID} Review decision (${CLOSE})`));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Stay' }));
    await settle(20);
    expect(unsavedChangesDialog()).toBeNull();
    expect(window.location.hash).toBe(RECORD_HASH);
    expect(within(panelOrFail()).getByLabelText(/^Comment/i)).toHaveValue(COMMENT);
    expect(page.fake.requestsTo('POST', ACTION_PATH), 'nothing sent').toHaveLength(0);
  });

  // @spec UI-PAGE-PANEL-036
  it('lets the user leave a clean panel without the unsaved-changes dialog', async () => {
    const page = await openAsLead();
    panelOrFail();

    await page.navigateTo('#/work');

    expect(unsavedChangesDialog()).toBeNull();
    expect(window.location.hash).toBe('#/work');
  });
});

describe('the rework scoring form and the unsaved-changes guard', () => {
  /** A returned record read by its assigned QAS: `score` mode with the QAS Rework attempt open. */
  function returnedForRework() {
    const rework = storedAttempt({ n: 3, stageType: 'qas_rework', owner: PEOPLE.qas });
    return neverSubmittedDraft({
      status: 'returned',
      versionCount: 1,
      submittedAtIso: '2026-10-02T17:00:00.000Z',
      score: 76,
      scoreClassification: 'medium',
      effectiveSeverity: 'high',
      reworkInProgress: true,
      slaAttempts: [submissionDone(), { ...storedAttempt({ n: 2, stageType: 'qa_lead_review', owner: null }), closedAtIso: '2026-10-07T17:00:00.000Z' }, rework],
      activeAttempt: activeAttemptOf(rework),
      allowedActions: ['update', 'submit'],
    });
  }

  // @spec UI-NAV-DIRTY-003
  it('holds a move away from a rework form with a changed rating with the unsaved-changes dialog', async () => {
    const record = returnedForRework();
    const form = await openScoringForm({ role: 'qas', hash: `#/evaluations/${record.id}`, records: [record] });
    expect(scoringFormRoot(), 'score mode on the returned record').not.toBeNull();

    await rate(form.user, 'L1', 3);
    await form.navigateTo('#/work');

    expect(guardDialog(), 'the unsaved-changes dialog').not.toBeNull();
    expect(window.location.hash).toBe(`#/evaluations/${record.id}`);
  });
});
