// App-level tests for the shared evaluation action panel (build slice 5,
// sub-slice 5b, area A1): src/evaluation/ActionPanel.jsx, the one shell the
// review, coaching and verification panels share, exercised through the
// review decision panel (src/evaluation/panels/ReviewPanel.jsx) that the
// evaluation page renders in `review` mode. Slice 5 hosts the three review
// actions (`DECISION_ACTIONS_HOSTED`); the coaching and verification panels
// reuse the shell in slice 6 and the pipeline side panel hosts it in 5c.
//
// Staged under tests/_pending/unit/evaluation/; the 5b pre-flight moves it
// unchanged to tests/unit/evaluation/, so the imports and vi.mock paths
// below are relative to that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md (Page
// Modes: `review` puts the record left and the review decision panel right;
// preselection inside a panel; Action Panels items 1 to 3, 6 and 7 and the
// keyboard paragraph on `data-shortcut-region`; Module Map rows of decision
// G100), the design-system design (ACTION_LABELS; unknown action keys never
// an enabled control; RadioGroup for exclusive choices; Textarea for every
// multiline field), the shell-and-navigation design (Keyboard Shortcuts,
// page-level shortcut target) and decisions G100 and G121 in
// docs/research/slice5/decisions-5.md.
//
// Module contract (G100): ActionPanel({ evaluation, panel, action, host,
// onDone }) and DECISION_ACTIONS_HOSTED (closeNotEscalated, returnForRework
// and assignToOperations in slice 5); ReviewPanel({ evaluation, action,
// host, onDone }) renders through ActionPanel.
//
// DOM contract (design-fixed): the panel root carries `data-shortcut-region`
// and holds the h2 "Review decision"; action cards are UI-DS RadioGroup
// items named by their ACTION_LABELS label with the one-line description as
// accessible description; the primary button is named by the chosen
// action's label; an unknown key reads "An action this version of Groundline
// does not support: {key}. Reload to update."
// Contract choices where no design fixes the detail: the Close, not
// escalated comment is a Textarea labelled "Comment"; Cancel is a button
// named "Cancel"; with no action chosen the panel shows exactly one other
// button (the disabled primary button) and the unmet list beneath it names
// the missing choice with the word "action".
//
// Partial in 5b: UI-PAGE-PANEL-001 (the side-panel half is 5c, the coaching
// and verification panels slice 6), UI-PAGE-PANEL-002 (the coaching and
// verification headings, slice 6), UI-DS-LABEL-001 and UI-DS-LABEL-017 (the
// later panels).
//
// The App is the black box (tests/unit/helpers/scoring-fixtures.js
// openScoringForm, which serves the record reads and record actions), fake
// timers at START_ISO (Thursday 2026-10-08 12:00 EDT); the open QA Lead
// Review attempt is due at 18:00 EDT, so no breach documentation is needed.
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is fictional.

import { within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { ActionPanel, DECISION_ACTIONS_HOSTED } from '../../../src/evaluation/ActionPanel.jsx';
import { ReviewPanel } from '../../../src/evaluation/panels/ReviewPanel.jsx';
import { pageModeFor } from '../../../src/evaluation/pageMode.js';
import { validate } from '../../../src/domain/schemas/validate.js';
import { evaluationRequestSchemas } from '../../../src/domain/schemas/evaluation.js';
import { isPageShortcutTarget, SHORTCUT_REGION_ATTR } from '../../../src/shell/shortcuts.js';
import { ACTION_LABELS } from '../../../src/ui/labels.js';
import { enabledButtons } from '../../helpers/server/signin-app-harness.js';
import {
  activeAttemptOf,
  fullClosedRecord,
  mainRegion,
  PEOPLE,
  scoredContent,
  squash,
  storedAttempt,
  submittedForReview,
} from '../../helpers/ui/evaluation-projections.js';
import { closeScoringForm, EVAL_ID, openScoringForm, settle } from '../helpers/scoring-fixtures.js';

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit: renderApp
// re-imports the App after vi.resetModules, which then reuses the transformed modules.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

// The real panel components, wrapped so a test can see that the page renders them.
vi.mock('../../../src/evaluation/ActionPanel.jsx', async (importOriginal) => {
  const real = await importOriginal();
  return { ...real, ActionPanel: vi.fn(real.ActionPanel) };
});
vi.mock('../../../src/evaluation/panels/ReviewPanel.jsx', async (importOriginal) => {
  const real = await importOriginal();
  return { ...real, ReviewPanel: vi.fn(real.ReviewPanel) };
});

const HASH = `#/evaluations/${EVAL_ID}`;
const REVIEW_ACTIONS = Object.freeze(['closeNotEscalated', 'returnForRework', 'assignToOperations']);
const UNKNOWN_KEY = 'escalateToDirector';
const RECORD_SECTION_IDS = ['summary', 'decision', 'rework-reason', 'coaching', 'verification', 'reopening', 'sla'];
const CLOSE_SUMMARY = `Closes ${EVAL_ID} as not escalated. Version 1 counts in quality reporting and recurrence.`;
const LONG_COMMENT = 'Minor gaps only; no coaching needed.';

// The program's active return reasons, in list order (the DEFAULT_RETURN_REASONS shape of
// tests/helpers/server/eval-review-server.js), as the read carries them while returnForRework is allowed.
const RETURN_REASON_OPTIONS = Object.freeze([
  { code: 'rating_too_high', label: 'Rating too high' },
  { code: 'rating_too_low', label: 'Rating too low' },
  { code: 'evidence_missing', label: 'Evidence missing' },
]);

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

/** The entries the server builds for a QA Lead on a submitted record of `severity` (EVAL's rules). */
function reviewEntries(severity, actions = REVIEW_ACTIONS) {
  const high = severity === 'high' || severity === 'critical';
  const byAction = {
    closeNotEscalated: entry('closeNotEscalated', { comment: high }, high ? 10 : null),
    returnForRework: entry('returnForRework', { reason: true, returnReasonCodes: true }),
    assignToOperations: entry('assignToOperations', { instructions: high }),
  };
  return actions.map((action) => byAction[action] ?? entry(action));
}

/**
 * A submitted record awaiting QA Lead review, read by the QA Lead at version 7, its open QA Lead Review
 * attempt snapshotting `severity` (High through RF-04 by default; Medium drops the flag).
 */
function reviewRecord({ severity = 'high', allowedActions } = {}) {
  const review = { ...storedAttempt({ n: 2, stageType: 'qa_lead_review', owner: null }), effectiveSeveritySnapshot: severity };
  const medium = severity === 'medium';
  return submittedForReview({
    ...(medium ? { content: scoredContent({ flags: {} }), effectiveSeverity: 'medium' } : {}),
    slaAttempts: [
      storedAttempt({
        n: 1,
        stageType: 'qas_submission',
        owner: PEOPLE.qas,
        startedAtIso: '2026-10-02T13:00:00.000Z',
        dueSoonAtIso: '2026-10-02T17:30:00.000Z',
        deadlineIso: '2026-10-02T22:00:00.000Z',
        followUpAtIso: '2026-10-02T23:00:00.000Z',
        closedAtIso: '2026-10-02T17:00:00.000Z',
      }),
      review,
    ],
    activeAttempt: activeAttemptOf(review),
    allowedActions: allowedActions ?? reviewEntries(severity),
    returnReasonOptions: RETURN_REASON_OPTIONS.map((o) => ({ ...o })),
  });
}

afterEach(() => {
  closeScoringForm();
  ActionPanel.mockClear();
  ReviewPanel.mockClear();
});

async function open(record, role = 'qa_lead') {
  const page = await openScoringForm({ role, hash: HASH, records: [record] });
  await settle(40);
  return page;
}

/** The review decision panel: the `data-shortcut-region` root holding the h2 "Review decision". */
function reviewPanel() {
  const heading = within(mainRegion()).queryByRole('heading', { level: 2, name: 'Review decision' });
  return heading?.closest(`[${SHORTCUT_REGION_ATTR}]`) ?? null;
}

function panelOrFail() {
  const panel = reviewPanel();
  expect(panel, 'the review decision panel').not.toBeNull();
  return panel;
}

function isDisabled(button) {
  return button.disabled || button.getAttribute('aria-disabled') === 'true';
}

function checkedRadios(panel) {
  return within(panel)
    .queryAllByRole('radio')
    .filter((radio) => radio.getAttribute('aria-checked') === 'true' || radio.checked === true);
}

async function choose(user, panel, action) {
  await user.click(within(panel).getByRole('radio', { name: ACTION_LABELS[action] }));
  await settle(20);
}

function primaryButton(panel, action) {
  return within(panel).getByRole('button', { name: ACTION_LABELS[action] });
}

/** The panel's buttons other than Cancel (combobox triggers and radios have their own roles). */
function nonCancelButtons(panel) {
  return within(panel)
    .queryAllByRole('button')
    .filter((button) => !/^cancel$/i.test(squash(button.textContent)) && button.getAttribute('aria-label') !== 'Cancel');
}

/** The panel's text before `node` (whitespace removed). */
function textBefore(panel, node) {
  const range = document.createRange();
  range.setStart(panel, 0);
  range.setEndBefore(node);
  return squash(range.toString());
}

/** The panel's text after `node` (whitespace removed). */
function textAfter(panel, node) {
  const range = document.createRange();
  range.setStartAfter(node);
  range.setEnd(panel, panel.childNodes.length);
  return squash(range.toString());
}

function lowestCommonAncestor(a, b) {
  let node = a?.parentElement ?? null;
  while (node && !node.contains(b)) node = node.parentElement;
  return node;
}

// ---------------------------------------------------------------------------

describe('one shared panel component', () => {
  // @spec UI-PAGE-PANEL-001
  it('hosts the three review decisions (the slice-6 list is pinned in ActionPanel-shared-form.test.jsx), and the page renders the review panel through the shared ActionPanel', async () => {
    expect(DECISION_ACTIONS_HOSTED).toEqual(expect.arrayContaining(REVIEW_ACTIONS));

    const record = reviewRecord();
    await open(record);
    expect(ReviewPanel).toHaveBeenCalled();
    expect(ReviewPanel.mock.calls.some(([props]) => props?.evaluation?.id === EVAL_ID)).toBe(true);
    expect(ActionPanel).toHaveBeenCalled();
    expect(ActionPanel.mock.calls.some(([props]) => props?.evaluation?.id === EVAL_ID)).toBe(true);
    panelOrFail();
  });

  // @spec UI-PAGE-PANEL-002
  it('starts the panel with the heading "Review decision"', async () => {
    await open(reviewRecord());
    const panel = panelOrFail();
    const headings = within(panel).getAllByRole('heading');
    expect(squash(headings[0].textContent)).toBe(squash('Review decision'));
    expect(headings[0].tagName).toBe('H2');
  });

  // @spec UI-PAGE-PANEL-039
  it('marks the panel root with data-shortcut-region, so focus inside it is never a page-level shortcut target', async () => {
    await open(reviewRecord());
    const panel = panelOrFail();
    expect(panel.hasAttribute(SHORTCUT_REGION_ATTR)).toBe(true);
    expect(panel.querySelector('#summary'), 'the record is outside the panel').toBeNull();
    const radio = within(panel).getAllByRole('radio')[0];
    radio.focus();
    expect(document.activeElement).toBe(radio);
    expect(isPageShortcutTarget(radio)).toBe(false);
    expect(isPageShortcutTarget(mainRegion().querySelector('#summary'))).toBe(true);
  });
});

describe('review mode layout', () => {
  // @spec UI-PAGE-MODE-011
  it('renders the record in the left column and the review decision panel in the right column', async () => {
    const record = reviewRecord();
    expect(pageModeFor(record)).toBe('review');
    await open(record);
    const panel = panelOrFail();
    const summary = mainRegion().querySelector('#summary');
    expect(summary, 'the record').not.toBeNull();

    const parent = lowestCommonAncestor(summary, panel);
    const recordColumn = [...parent.children].find((child) => child.contains(summary));
    const panelColumn = [...parent.children].find((child) => child.contains(panel));
    expect(recordColumn).toBeDefined();
    expect(panelColumn).toBeDefined();
    expect(recordColumn).not.toBe(panelColumn);
    expect(Boolean(recordColumn.compareDocumentPosition(panelColumn) & Node.DOCUMENT_POSITION_FOLLOWING), 'the record column comes first').toBe(true);
    expect(recordColumn.contains(panel)).toBe(false);
  });

  // @spec UI-PAGE-MODE-016
  it('renders every record section of the projection in review mode, the same sections a read-mode reader sees', async () => {
    const reviewable = fullClosedRecord({ status: 'submitted', closure: null, closedAtIso: null, allowedActions: reviewEntries('high') });
    expect(pageModeFor(reviewable)).toBe('review');
    await open(reviewable);
    panelOrFail();
    const present = () => RECORD_SECTION_IDS.filter((id) => mainRegion().querySelector(`#${id}`));
    const leadSections = present();
    expect(leadSections).toEqual(expect.arrayContaining(['summary', 'decision', 'rework-reason', 'coaching', 'sla']));

    closeScoringForm();
    const readOnly = { ...reviewable, allowedActions: [] };
    expect(pageModeFor(readOnly)).toBe('read');
    await open(readOnly, 'program_director');
    expect(reviewPanel()).toBeNull();
    expect(present()).toEqual(leadSections);
  });
});

describe('action cards', () => {
  // @spec UI-PAGE-PANEL-003, UI-DS-LABEL-001, UI-DS-A11Y-002
  it('offers several actions as a RadioGroup of cards labelled from ACTION_LABELS, each with a one-line description', async () => {
    await open(reviewRecord());
    const panel = panelOrFail();
    const group = within(panel).getByRole('radiogroup');
    const radios = within(group).getAllByRole('radio');
    expect(radios).toHaveLength(3);
    for (const action of REVIEW_ACTIONS) {
      const radio = within(group).getByRole('radio', { name: ACTION_LABELS[action] });
      expect(radio).toHaveAccessibleDescription(/\S/);
    }
    expect(within(panel).queryAllByRole('listbox')).toHaveLength(0);
  });

  // @spec UI-PAGE-PANEL-004
  it('offers as cards only the actions the record lists in allowedActions for the reader', async () => {
    await open(reviewRecord({ allowedActions: reviewEntries('high', ['closeNotEscalated', 'assignToOperations']) }));
    const panel = panelOrFail();
    expect(within(panel).getAllByRole('radio')).toHaveLength(2);
    expect(within(panel).getByRole('radio', { name: ACTION_LABELS.closeNotEscalated })).toBeInTheDocument();
    expect(within(panel).getByRole('radio', { name: ACTION_LABELS.assignToOperations })).toBeInTheDocument();
    expect(within(panel).queryByRole('radio', { name: ACTION_LABELS.returnForRework })).toBeNull();
    expect(within(panel).queryByRole('button', { name: ACTION_LABELS.returnForRework })).toBeNull();
  });

  // @spec UI-PAGE-PANEL-005, UI-DS-LABEL-017, UI-DS-LABEL-018
  it('lists an action key it has no label for as an unsupported action, never as a card or an enabled control', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const record = reviewRecord({ allowedActions: [...reviewEntries('high', ['closeNotEscalated', 'assignToOperations']), entry(UNKNOWN_KEY)] });
      await open(record);
      const panel = panelOrFail();
      expect(squash(panel.textContent)).toContain(squash(`An action this version of Groundline does not support: ${UNKNOWN_KEY}. Reload to update.`));
      expect(within(panel).getAllByRole('radio')).toHaveLength(2);
      expect(within(panel).queryByRole('radio', { name: new RegExp(UNKNOWN_KEY) })).toBeNull();
      for (const button of enabledButtons(mainRegion())) expect(button.textContent ?? '', 'no enabled control for the unknown key').not.toContain(UNKNOWN_KEY);
    } finally {
      errorSpy.mockRestore();
      warnSpy.mockRestore();
    }
  });
});

describe('preselection', () => {
  // @spec UI-PAGE-MODE-018
  it('preselects the only allowed action when the page opens with no chosen action', async () => {
    await open(reviewRecord({ allowedActions: reviewEntries('high', ['closeNotEscalated']) }));
    const panel = panelOrFail();
    const comment = within(panel).getByRole('textbox', { name: /^Comment/i });
    expect(comment).toBeInTheDocument();
    expect(primaryButton(panel, 'closeNotEscalated')).toBeInTheDocument();
  });

  // @spec UI-PAGE-MODE-019, UI-PAGE-PANEL-037
  it('preselects no action when several are allowed, shows the primary button disabled and lists the missing action choice beneath it', async () => {
    await open(reviewRecord());
    const panel = panelOrFail();
    expect(checkedRadios(panel)).toHaveLength(0);
    expect(within(panel).queryAllByRole('textbox')).toHaveLength(0);

    const buttons = nonCancelButtons(panel);
    expect(buttons, 'one primary button').toHaveLength(1);
    expect(isDisabled(buttons[0])).toBe(true);
    expect(textAfter(panel, buttons[0])).toMatch(/action/i);
  });
});

describe('inputs, summary and the primary button', () => {
  // @spec UI-PAGE-PANEL-006, UI-PAGE-PANEL-008, UI-DS-FORM-007
  it('renders each input of the chosen action as a labelled Field, every text input a Textarea', async () => {
    const page = await open(reviewRecord());
    for (const action of REVIEW_ACTIONS) {
      await choose(page.user, panelOrFail(), action);
      const panel = panelOrFail();
      const controls = [...within(panel).queryAllByRole('textbox'), ...within(panel).queryAllByRole('combobox')];
      expect(controls.length, action).toBeGreaterThan(0);
      for (const control of controls) expect(control, `${action}: a labelled field`).toHaveAccessibleName(/\S/);
      for (const textbox of within(panel).queryAllByRole('textbox')) expect(textbox.tagName, `${action}: ${textbox.getAttribute('name') ?? ''}`).toBe('TEXTAREA');
    }
  });

  // @spec UI-PAGE-PANEL-007
  it('shows a hint built from the entry requires and minLength on a required input', async () => {
    const page = await open(reviewRecord());
    await choose(page.user, panelOrFail(), 'closeNotEscalated');
    const comment = within(panelOrFail()).getByRole('textbox', { name: /^Comment/i });
    expect(comment).toHaveAccessibleDescription(/At least 10 characters/i);
    expect(comment).toHaveAccessibleDescription(/High/);
  });

  // @spec UI-PAGE-PANEL-016, UI-PAGE-PANEL-017
  it('shows the effect summary above one primary button named for the chosen action', async () => {
    const page = await open(reviewRecord());
    await choose(page.user, panelOrFail(), 'closeNotEscalated');
    const panel = panelOrFail();
    const button = primaryButton(panel, 'closeNotEscalated');
    expect(nonCancelButtons(panel)).toEqual([button]);
    expect(textBefore(panel, button)).toContain(squash(CLOSE_SUMMARY));
    expect(textAfter(panel, button)).not.toContain(squash(CLOSE_SUMMARY));

    await choose(page.user, panelOrFail(), 'assignToOperations');
    const after = panelOrFail();
    expect(within(after).getByRole('button', { name: ACTION_LABELS.assignToOperations })).toBeInTheDocument();
    expect(within(after).queryByRole('button', { name: ACTION_LABELS.closeNotEscalated })).toBeNull();
  });

  // @spec UI-PAGE-PANEL-018, UI-PAGE-PANEL-019
  it("enables the primary button only when validate passes for the action's request schema, listing the validate messages beneath it until then", async () => {
    const page = await open(reviewRecord());
    await choose(page.user, panelOrFail(), 'returnForRework');
    let panel = panelOrFail();

    // A reason code in the whole-evaluation row, so only the reason is unmet.
    const group = within(panel).getByRole('group', { name: /Why is it returned\?/ });
    await page.user.click(within(group).getAllByRole('combobox')[0]);
    await settle(10);
    await page.user.click(within(document.body).getByRole('option', { name: 'Evidence missing' }));
    await settle(10);
    await page.user.keyboard('{Escape}');
    await settle(10);

    const shortReason = 'Too short';
    const expected = validate(evaluationRequestSchemas.returnForRework, {
      baseVersion: 7,
      reason: shortReason,
      returnReasonCodes: [{ code: 'evidence_missing', target: null }],
    });
    expect(expected.ok).toBe(false);
    panel = panelOrFail();
    await page.user.type(within(panel).getByRole('textbox', { name: /^Reason/i }), shortReason);
    await settle(20);
    panel = panelOrFail();
    let button = primaryButton(panel, 'returnForRework');
    expect(isDisabled(button)).toBe(true);
    expect(textAfter(panel, button)).toContain(squash(expected.fields.reason));

    await page.user.type(within(panel).getByRole('textbox', { name: /^Reason/i }), ': the L2 rating needs the evidence timestamp.');
    await settle(20);
    panel = panelOrFail();
    button = primaryButton(panel, 'returnForRework');
    expect(isDisabled(button)).toBe(false);
    expect(textAfter(panel, button)).not.toContain(squash(expected.fields.reason));
    expect(page.actions(EVAL_ID, 'returnForRework'), 'nothing is sent before the button is activated').toHaveLength(0);
  });

  // @spec UI-PAGE-PANEL-020
  it('clears the chosen action and its inputs on Cancel', async () => {
    const page = await open(reviewRecord());
    await choose(page.user, panelOrFail(), 'closeNotEscalated');
    await page.user.type(within(panelOrFail()).getByRole('textbox', { name: /^Comment/i }), LONG_COMMENT);
    await settle(20);

    await page.user.click(within(panelOrFail()).getByRole('button', { name: 'Cancel' }));
    await settle(20);
    const panel = panelOrFail();
    expect(checkedRadios(panel)).toHaveLength(0);
    expect(within(panel).queryAllByRole('textbox')).toHaveLength(0);

    await choose(page.user, panel, 'closeNotEscalated');
    expect(within(panelOrFail()).getByRole('textbox', { name: /^Comment/i })).toHaveValue('');
    expect(page.actions(EVAL_ID, 'closeNotEscalated')).toHaveLength(0);
  });
});
