// App-level tests for the review decision panel's keyboard shortcuts (build
// slice 5, sub-slice 5b, area A6): inside the panel, with focus outside a
// text field and keyboard shortcuts on, the first letter shown on an action
// card selects it (C, R and A in the review panel); Ctrl+Enter anywhere in
// the panel, a Textarea included, activates the enabled primary button
// whether or not single-key shortcuts are on.
//
// Staged under tests/_pending/unit/evaluation/; the 5b pre-flight moves it
// unchanged to tests/unit/evaluation/, so the imports and vi.mock paths
// below are relative to that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md (Action
// Panels, the keyboard paragraph: action-card letters through the shell's
// page-level target rule and useShortcutsEnabled, Ctrl+Enter from anywhere
// in the panel), the shell-and-navigation design (Keyboard Shortcuts: the
// user menu's keyboard-shortcuts switch) and the design-system design
// (UI-DS-FORM-013: Ctrl+Enter in a Textarea is left to the owning form).
//
// DOM contract (design-fixed): the panel root carries `data-shortcut-region`
// and holds the h2 "Review decision"; action cards are radios named by
// their ACTION_LABELS label; the primary button is named by the chosen
// action's label; the Close, not escalated comment is the Textarea
// labelled "Comment" (the A1 contract).
//
// UI-PAGE-PANEL-034 and 035 also name the coaching and verification panels
// (coaching-shortcuts.test.jsx) and the pipeline side panel host
// (tests/unit/work/side-panel-verification.test.jsx).
//
// The App is the black box (tests/unit/helpers/scoring-fixtures.js
// openScoringForm), fake timers at START_ISO (Thursday 2026-10-08 12:00
// EDT); the open QA Lead Review attempt is due at 18:00 EDT, so no breach
// documentation is needed.
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is fictional.

import { act, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { ACTION_LABELS } from '../../../src/ui/labels.js';
import {
  activeAttemptOf,
  mainRegion,
  PEOPLE,
  scoredContent,
  storedAttempt,
  submittedForReview,
  TEXT,
} from '../../helpers/ui/evaluation-projections.js';
import { closeScoringForm, EVAL_ID, openScoringForm, settle, topBar } from '../helpers/scoring-fixtures.js';

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit: renderApp
// re-imports the App after vi.resetModules, which then reuses the transformed modules.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

// Every fake API of this file also answers the program SLA configuration read the review panel's effect summary makes (G121).
vi.mock('../../helpers/server/boot-fake-api.js', async (importOriginal) => {
  const actual = await importOriginal();
  const { PROGRAM_SLA_CONFIG: config } = await import('../../helpers/server/sla-close-fixtures.js');
  return {
    ...actual,
    createFakeApi(...args) {
      const fake = actual.createFakeApi(...args);
      fake.on('GET', '/api/program-sla-configs', () =>
        actual.reply(200, { data: [{ ...config, programCode: 'HAVEN' }], meta: { storeEpoch: actual.STORE_EPOCH, storeRev: 42, nextCursor: null } }),
      );
      return fake;
    },
  };
});

const HASH = `#/evaluations/${EVAL_ID}`;
const CTRL_ENTER = '{Control>}{Enter}{/Control}';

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

/**
 * A submitted record awaiting QA Lead review, read by the QA Lead. Medium:
 * Close, not escalated needs no comment. High (RF-04): it needs a comment of
 * at least 10 characters.
 */
function reviewRecord({ severity = 'medium' } = {}) {
  const high = severity === 'high';
  const review = { ...storedAttempt({ n: 2, stageType: 'qa_lead_review' }), effectiveSeveritySnapshot: severity };
  return submittedForReview({
    ...(high ? {} : { content: scoredContent({ flags: {} }), effectiveSeverity: 'medium' }),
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
    allowedActions: [
      entry('closeNotEscalated', { comment: high }, high ? 10 : null),
      entry('returnForRework', { reason: true, returnReasonCodes: true }),
      entry('assignToOperations', { instructions: high }),
    ],
    returnReasonOptions: [{ code: 'rating_too_low', label: 'Rating too low' }],
  });
}

afterEach(() => {
  closeScoringForm();
});

async function open(options = {}) {
  const page = await openScoringForm({ role: 'qa_lead', hash: HASH, records: [reviewRecord(options)] });
  await settle(40);
  return page;
}

function reviewPanel() {
  const heading = within(mainRegion()).queryByRole('heading', { level: 2, name: 'Review decision' });
  const panel = heading?.closest('[data-shortcut-region]') ?? null;
  expect(panel, 'the review decision panel').not.toBeNull();
  return panel;
}

function card(action) {
  return within(reviewPanel()).getByRole('radio', { name: ACTION_LABELS[action] });
}

function isChecked(radio) {
  return radio.checked === true || radio.getAttribute('aria-checked') === 'true';
}

function chosenActions() {
  return ['closeNotEscalated', 'returnForRework', 'assignToOperations'].filter((action) => isChecked(card(action)));
}

function comment() {
  return within(reviewPanel()).getByRole('textbox', { name: /^Comment/i });
}

async function focus(el) {
  await act(async () => {
    el.focus();
  });
  await settle(5);
}

async function press(page, keys) {
  await page.user.keyboard(keys);
  await settle(20);
}

async function choose(page, action) {
  await page.user.click(card(action));
  await settle(20);
}

/** Turn the user menu's keyboard-shortcuts switch off, as the user does. */
async function turnShortcutsOff(page) {
  const name = page.authMe.data.user.name;
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const trigger = within(topBar()).getByRole('button', { name: new RegExp(`${escaped}|user menu|account menu`, 'i') });
  await page.user.click(trigger);
  await settle(20);
  const toggle = within(document.body).getByRole('switch', { name: /keyboard shortcuts/i });
  if (toggle.getAttribute('aria-checked') === 'true') await page.user.click(toggle);
  await settle(20);
  expect(within(document.body).getByRole('switch', { name: /keyboard shortcuts/i })).toHaveAttribute('aria-checked', 'false');
  await press(page, '{Escape}');
}

// ---------------------------------------------------------------------------

describe('action-card letters', () => {
  // @spec UI-PAGE-PANEL-034
  it('selects Close, not escalated, Return for rework and Assign to Operations with C, R and A while focus is on a card', async () => {
    const page = await open();
    await focus(card('closeNotEscalated'));

    await press(page, 'r');
    expect(chosenActions()).toEqual(['returnForRework']);
    await focus(card('returnForRework'));
    await press(page, 'a');
    expect(chosenActions()).toEqual(['assignToOperations']);
    await focus(card('assignToOperations'));
    await press(page, 'c');
    expect(chosenActions()).toEqual(['closeNotEscalated']);
  });

  // @spec UI-PAGE-PANEL-034
  it('types the letter into a text field instead of switching the action', async () => {
    const page = await open();
    await choose(page, 'closeNotEscalated');
    await focus(comment());
    await press(page, 'ra');
    expect(chosenActions()).toEqual(['closeNotEscalated']);
    expect(comment()).toHaveValue('ra');
  });

  // @spec UI-PAGE-PANEL-034
  it('ignores the letters while focus is outside the panel', async () => {
    const page = await open();
    await choose(page, 'closeNotEscalated');
    const outside = within(topBar()).getAllByRole('button')[0];
    await focus(outside);
    expect(reviewPanel().contains(document.activeElement)).toBe(false);
    await press(page, 'r');
    expect(chosenActions()).toEqual(['closeNotEscalated']);
  });

  // @spec UI-PAGE-PANEL-034
  it('ignores the letters while the keyboard-shortcuts switch is off', async () => {
    const page = await open();
    await turnShortcutsOff(page);
    await choose(page, 'closeNotEscalated');
    await focus(card('closeNotEscalated'));
    await press(page, 'r');
    await press(page, 'a');
    expect(chosenActions()).toEqual(['closeNotEscalated']);
  });
});

describe('Ctrl+Enter', () => {
  // @spec UI-PAGE-PANEL-035
  it('activates the enabled primary button from inside the comment Textarea', async () => {
    const page = await open();
    await choose(page, 'closeNotEscalated');
    await page.user.type(comment(), TEXT.notEscalatedComment);
    await settle(20);
    await focus(comment());
    await press(page, CTRL_ENTER);
    expect(page.actions(EVAL_ID, 'closeNotEscalated')).toHaveLength(1);
    expect(page.writes()).toHaveLength(1);
  });

  // @spec UI-PAGE-PANEL-035
  it('activates the enabled primary button with focus on an action card', async () => {
    const page = await open();
    await choose(page, 'closeNotEscalated');
    await focus(card('closeNotEscalated'));
    await press(page, CTRL_ENTER);
    expect(page.actions(EVAL_ID, 'closeNotEscalated')).toHaveLength(1);
  });

  // @spec UI-PAGE-PANEL-035
  it('activates the primary button while single-key shortcuts are off', async () => {
    const page = await open();
    await turnShortcutsOff(page);
    await choose(page, 'closeNotEscalated');
    await focus(comment());
    await press(page, CTRL_ENTER);
    expect(page.actions(EVAL_ID, 'closeNotEscalated')).toHaveLength(1);
  });

  // @spec UI-PAGE-PANEL-035
  it('sends nothing while the primary button is disabled', async () => {
    // High: the comment is required with at least 10 characters.
    const page = await open({ severity: 'high' });
    await choose(page, 'closeNotEscalated');
    await page.user.type(comment(), 'Too short');
    await settle(20);
    const button = within(reviewPanel()).getByRole('button', { name: ACTION_LABELS.closeNotEscalated });
    expect(button.disabled || button.getAttribute('aria-disabled') === 'true', 'the primary button is disabled').toBe(true);
    await focus(comment());
    await press(page, CTRL_ENTER);
    expect(page.writes()).toHaveLength(0);
  });
});
