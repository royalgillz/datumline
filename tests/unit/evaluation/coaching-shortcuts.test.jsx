// App-level tests for the keyboard shortcuts of the coaching and
// verification panels (build slice 6, sub-slice 6b, area B5): inside the
// verification panel, with focus outside a text field and keyboard
// shortcuts on, A and R select Accept and close and Return to Operations;
// the coaching panel has no action cards and so no card letters (decision
// G134); Ctrl+Enter anywhere in either panel, a Textarea included,
// activates the enabled primary button (Submit coaching in the coaching
// panel) whether or not single-key shortcuts are on; both panel roots carry
// `data-shortcut-region`, so page-level shortcuts skip focus inside them.
//
// Staged under tests/_pending/slice6/unit/evaluation/; the 6b pre-flight
// moves it to tests/unit/evaluation/ by removing the `_pending/slice6/`
// segment (G147), so the imports and vi.mock paths below are relative to
// that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md (Action
// Panels, the keyboard paragraph: action-card letters through the shell's
// page-level target rule and useShortcutsEnabled, Ctrl+Enter from anywhere
// in the panel), the shell-and-navigation design (Keyboard Shortcuts:
// `SHORTCUT_REGION_ATTR`, `isPageShortcutTarget`, the user menu's
// keyboard-shortcuts switch), the design-system design (UI-DS-FORM-013:
// Ctrl+Enter in a Textarea is left to the owning form) and decision G134 in
// docs/research/slice6/decisions-6.md.
//
// DOM contract shared with tests/unit/evaluation/review-shortcuts.test.jsx
// and the 6a panel tests: each panel root carries `data-shortcut-region` and
// holds its h2 ("Coaching for {Care Navigator name}", "Verify coaching");
// the verification cards are radios whose names start with "Accept and
// close" and "Return to Operations"; a primary button is named by its
// action's label; the coaching notes input is the Textarea whose name starts
// "Coaching notes"; the Return to Operations reason is the Textarea labelled
// "Reason".
//
// UI-PAGE-PANEL-034, 035 and 039 also name the pipeline side panel host of
// the verification panel; tests/unit/work/side-panel-verification.test.jsx
// covers that host.
//
// The App is the black box (tests/unit/helpers/scoring-fixtures.js
// openScoringForm), fake timers at START_ISO (Thursday 2026-10-08 12:00
// EDT); the open Ops Coaching and QA Lead Verification attempts are on
// track, so no breach documentation is needed. Records come from
// tests/helpers/ui/coaching-projections.js.
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is fictional.

import { act, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { isPageShortcutTarget, SHORTCUT_REGION_ATTR } from '../../../src/shell/shortcuts.js';
import { ACTION_LABELS } from '../../../src/ui/labels.js';
import {
  coachEntries,
  coachingAssigned,
  coachingDelivered,
  coachingRevision,
  draftResponse,
  filledFields,
  verifyEntries,
} from '../../helpers/ui/coaching-projections.js';
import { mainRegion } from '../../helpers/ui/evaluation-projections.js';
import { closeScoringForm, EVAL_ID, openScoringForm, settle, topBar } from '../helpers/scoring-fixtures.js';

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

// Every fake API of this file also answers the program SLA configuration read the panels' effect summaries make.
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
const COACHING_HEADING = 'Coaching for Test Navigator One';
const VERIFY_HEADING = 'Verify coaching';
const RETURN_REASON = 'The corrective action names no checklist step to add.';
const VERIFY_ACTIONS = Object.freeze(['acceptCoaching', 'returnCoaching']);

/** Coach mode with every submitCoaching input filled: Submit coaching is enabled at once. */
const completeCoaching = () => coachingRevision({ allowedActions: coachEntries(), coachingResponse: draftResponse(2, filledFields()) });
/** Coach mode right after the assignment: the inputs empty, Submit coaching disabled. */
const emptyCoaching = () => coachingAssigned({ allowedActions: coachEntries() });
/** Verify mode on a submitted first attempt. */
const verifiable = () => coachingDelivered({ allowedActions: verifyEntries() });

afterEach(() => {
  closeScoringForm();
});

async function openCoach(record = completeCoaching()) {
  const page = await openScoringForm({ role: 'ops_personnel', hash: HASH, records: [record] });
  await settle(40);
  return page;
}

async function openVerify(record = verifiable()) {
  const page = await openScoringForm({ role: 'qa_lead', hash: HASH, records: [record] });
  await settle(40);
  return page;
}

function panelNamed(name) {
  const heading = within(mainRegion()).queryByRole('heading', { level: 2, name });
  const panel = heading?.closest(`[${SHORTCUT_REGION_ATTR}]`) ?? null;
  expect(panel, `the panel headed "${name}"`).not.toBeNull();
  return panel;
}

const coachingPanel = () => panelNamed(COACHING_HEADING);
const verificationPanel = () => panelNamed(VERIFY_HEADING);

function card(action) {
  return within(verificationPanel()).getByRole('radio', { name: new RegExp(`^${ACTION_LABELS[action]}`) });
}

function isChecked(radio) {
  return radio.checked === true || radio.getAttribute('aria-checked') === 'true';
}

function chosenActions() {
  return VERIFY_ACTIONS.filter((action) => isChecked(card(action)));
}

const notes = () => within(coachingPanel()).getByRole('textbox', { name: /^Coaching notes/i });
const reason = () => within(verificationPanel()).getByRole('textbox', { name: /^Reason/i });
const isDisabled = (button) => button.disabled || button.getAttribute('aria-disabled') === 'true';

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

describe('the shortcut region', () => {
  // @spec UI-PAGE-PANEL-039
  it.each([
    ['coaching', openCoach, coachingPanel],
    ['verification', openVerify, verificationPanel],
  ])('marks the %s panel root with data-shortcut-region, so page shortcuts skip focus inside it', async (_name, openPanel, panelOf) => {
    await openPanel();
    const panel = panelOf();
    expect(panel.hasAttribute(SHORTCUT_REGION_ATTR)).toBe(true);
    // The region is the panel root itself: its h2 is the first heading inside, and no record section is inside it.
    expect(within(panel).getAllByRole('heading')[0].tagName).toBe('H2');
    expect(panel.querySelector('#summary')).toBeNull();
    for (const control of panel.querySelectorAll('button, input, textarea, [role="radio"]')) expect(isPageShortcutTarget(control)).toBe(false);
    expect(isPageShortcutTarget(mainRegion().querySelector('#summary'))).toBe(true);
  });
});

describe('action-card letters', () => {
  // @spec UI-PAGE-PANEL-034
  it('selects Return to Operations and Accept and close with R and A while focus is on a verification card', async () => {
    const page = await openVerify();
    expect(chosenActions(), 'two actions: none preselected').toEqual([]);
    await focus(card('acceptCoaching'));

    await press(page, 'r');
    expect(chosenActions()).toEqual(['returnCoaching']);
    await focus(card('returnCoaching'));
    await press(page, 'a');
    expect(chosenActions()).toEqual(['acceptCoaching']);
  });

  // @spec UI-PAGE-PANEL-034
  it('types the letter into the Reason Textarea instead of switching the action', async () => {
    const page = await openVerify();
    await choose(page, 'returnCoaching');
    await focus(reason());
    await press(page, 'ar');
    expect(chosenActions()).toEqual(['returnCoaching']);
    expect(reason()).toHaveValue('ar');
  });

  // @spec UI-PAGE-PANEL-034
  it('ignores the letters while focus is outside the verification panel', async () => {
    const page = await openVerify();
    await choose(page, 'acceptCoaching');
    await focus(within(topBar()).getAllByRole('button')[0]);
    expect(verificationPanel().contains(document.activeElement)).toBe(false);
    await press(page, 'r');
    expect(chosenActions()).toEqual(['acceptCoaching']);
  });

  // @spec UI-PAGE-PANEL-034
  it('ignores the letters while the keyboard-shortcuts switch is off', async () => {
    const page = await openVerify();
    await turnShortcutsOff(page);
    await choose(page, 'acceptCoaching');
    await focus(card('acceptCoaching'));
    await press(page, 'r');
    expect(chosenActions()).toEqual(['acceptCoaching']);
  });

  // G134: the coaching panel is one form with no action cards, so it has no card letters.
  // @spec UI-PAGE-PANEL-034
  it('offers no action cards in the coaching panel, and its buttons do nothing on a letter', async () => {
    const page = await openCoach();
    expect(within(coachingPanel()).queryAllByRole('radio', { name: new RegExp(`^(${ACTION_LABELS.saveCoachingDraft}|${ACTION_LABELS.submitCoaching})`) })).toEqual([]);
    await focus(within(coachingPanel()).getByRole('button', { name: ACTION_LABELS.saveCoachingDraft }));
    await press(page, 'sdc');
    expect(page.writes()).toHaveLength(0);
    expect(coachingPanel().contains(document.activeElement), 'focus stays in the panel').toBe(true);
  });
});

describe('Ctrl+Enter', () => {
  // @spec UI-PAGE-PANEL-035
  it('activates Submit coaching from inside the coaching notes Textarea, never Save coaching draft', async () => {
    const page = await openCoach();
    expect(isDisabled(within(coachingPanel()).getByRole('button', { name: ACTION_LABELS.submitCoaching }))).toBe(false);
    await focus(notes());
    await press(page, CTRL_ENTER);
    expect(page.actions(EVAL_ID, 'submitCoaching')).toHaveLength(1);
    expect(page.actions(EVAL_ID, 'saveCoachingDraft')).toHaveLength(0);
    expect(page.writes()).toHaveLength(1);
  });

  // @spec UI-PAGE-PANEL-035
  it('activates Submit coaching with focus on the Save coaching draft button', async () => {
    const page = await openCoach();
    await focus(within(coachingPanel()).getByRole('button', { name: ACTION_LABELS.saveCoachingDraft }));
    await press(page, CTRL_ENTER);
    expect(page.actions(EVAL_ID, 'submitCoaching')).toHaveLength(1);
    expect(page.actions(EVAL_ID, 'saveCoachingDraft')).toHaveLength(0);
  });

  // @spec UI-PAGE-PANEL-035
  it('activates Submit coaching while single-key shortcuts are off', async () => {
    const page = await openCoach();
    await turnShortcutsOff(page);
    await focus(notes());
    await press(page, CTRL_ENTER);
    expect(page.actions(EVAL_ID, 'submitCoaching')).toHaveLength(1);
  });

  // @spec UI-PAGE-PANEL-035
  it('sends nothing from the coaching panel while Submit coaching is disabled', async () => {
    const page = await openCoach(emptyCoaching());
    expect(isDisabled(within(coachingPanel()).getByRole('button', { name: ACTION_LABELS.submitCoaching })), 'empty inputs').toBe(true);
    await focus(notes());
    await press(page, CTRL_ENTER);
    expect(page.writes()).toHaveLength(0);
  });

  // @spec UI-PAGE-PANEL-035
  it('activates Accept and close with focus on its card', async () => {
    const page = await openVerify();
    await choose(page, 'acceptCoaching');
    await focus(card('acceptCoaching'));
    await press(page, CTRL_ENTER);
    expect(page.actions(EVAL_ID, 'acceptCoaching')).toHaveLength(1);
    expect(page.writes()).toHaveLength(1);
  });

  // @spec UI-PAGE-PANEL-035
  it('activates Return to Operations from inside the Reason Textarea, with shortcuts off', async () => {
    const page = await openVerify();
    await turnShortcutsOff(page);
    await choose(page, 'returnCoaching');
    await page.user.type(reason(), RETURN_REASON);
    await settle(20);
    await focus(reason());
    await press(page, CTRL_ENTER);
    const sent = page.actions(EVAL_ID, 'returnCoaching');
    expect(sent).toHaveLength(1);
    expect(sent[0].body).toMatchObject({ reason: RETURN_REASON });
  });

  // @spec UI-PAGE-PANEL-035
  it('sends nothing from the verification panel while the primary button is disabled', async () => {
    // The Return to Operations reason needs at least 10 characters after trimming.
    const page = await openVerify();
    await choose(page, 'returnCoaching');
    await page.user.type(reason(), 'Too short');
    await settle(20);
    expect(isDisabled(within(verificationPanel()).getByRole('button', { name: ACTION_LABELS.returnCoaching })), 'a 9-character reason').toBe(true);
    await focus(reason());
    await press(page, CTRL_ENTER);
    expect(page.writes()).toHaveLength(0);
  });
});
