// App-level tests for the breach documentation half of the coaching panel
// (build slice 6, sub-slice 6a, area A5): the breach fields on
// src/evaluation/panels/CoachingPanel.jsx (through the shared
// src/evaluation/ActionPanel.jsx and its `sharedForm`) for Submit coaching on
// an evaluation whose Ops Coaching attempt is overdue; the categories
// offered; the other-reason field; the need shown inside the panel, not as a
// page banner; the primary button and the unmet list; the send carrying
// `breach`; and the draft-save rule of decision G135 (Save coaching draft
// never needs, never sends and never clears the breach values). The rechecks
// of actionRequirements while the panel is open are
// coaching-requirements.test.jsx; the verification panel half is
// verification-panel-breach.test.jsx.
//
// Staged under tests/_pending/slice6/unit/evaluation/; the 6a pre-flight
// moves it unchanged to tests/unit/evaluation/ (G147), so the imports and
// vi.mock paths below are relative to that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md (Action
// Panels items 4 and 7, the Coaching row; Banners: an action panel's breach
// need shows inside the panel), the SLA design (Breach Documentation; Breach
// categories: active ones in `order`; SLA-CLOCK-007: never for
// saveCoachingDraft) and decisions G134 (one form, Submit coaching primary,
// Save coaching draft secondary), G135 (inputs start from the saved
// `coachingResponse`; the requirement run and breach fields serve
// submitCoaching only; breach values stay across a draft save, are never
// sent with it and keep the panel dirty while non-empty) and G148 (the
// rules shared with the Reopen dialog; their markers are [x]) in
// docs/research/slice6/decisions-6.md.
//
// Module contract (G134, G139): CoachingPanel({ evaluation, action, host,
// onDone, onResult, ...hostProps }) renders ActionPanel with `sharedForm:
// { primary: "submitCoaching", secondary: "saveCoachingDraft" }`; BreachFields
// and useActionRequirements are reused unchanged; one intent per send to
// `POST /api/evaluations/:id/actions/<action>`.
//
// DOM contract (with the 6a A2 and A3 tests):
//   - the coaching panel is the element marked `data-shortcut-region` holding
//     the h2 "Coaching for {Care Navigator name}";
//   - no action cards; the primary button "Submit coaching" and the secondary
//     button "Save coaching draft" (ACTION_LABELS);
//   - the coaching notes Textarea is labelled "Coaching notes";
//   - the breach fields are the combobox "Breach category", the Textarea
//     "Explanation" and, for a category of kind `other`, "Other reason";
//   - the unmet list is `[data-slot="unmet-requirements"]`, one `li` per
//     unmet requirement as "{label}: {message}";
//   - the unsaved-changes dialog reads "Leave without saving?".
//
// The record is the Operational Personnel user's assigned_ops evaluation
// built on tests/helpers/ui/evaluation-projections.js `withOperations`, its
// coachingResponse a saved draft holding every field submitCoaching needs
// (savedAtIso set, submittedAtIso null: the server's newCoachingResponse
// shape after a draft save), so only the breach fields stand between the
// coach and the send. Fake timers at START_ISO (Thursday 2026-10-08 12:00
// EDT). The bootstrap's breach categories are HAVEN's three active ones plus
// an inactive HAVEN category and a NOVA category, out of order.
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is fictional.

import { cleanup, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { ACTION_LABELS } from '../../../src/ui/labels.js';
import { reply, replyError, START_ISO, STORE_EPOCH } from '../../helpers/server/boot-fake-api.js';
import { CATEGORY, SHORT_EXPLANATION_MESSAGE } from '../../helpers/server/sla-close-fixtures.js';
import { settle } from '../../helpers/server/signin-app-harness.js';
import {
  activeAttemptOf,
  closeEvaluationPage,
  EVAL_ID,
  mainRegion,
  openEvaluationPage,
  pageBanners,
  PEOPLE,
  storedAttempt,
  TEXT,
  withOperations,
} from '../../helpers/ui/evaluation-projections.js';
import { ulidId } from '../../helpers/ui/work-item-fixtures.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';

vi.mock('../../helpers/ui/work-item-fixtures.js', async (importOriginal) => {
  const actual = await importOriginal();
  const { CATEGORY: C } = await import('../../helpers/server/sla-close-fixtures.js');
  return {
    ...actual,
    bootstrapWithDirectory(...args) {
      const body = actual.bootstrapWithDirectory(...args);
      body.data.breachCategories = [C.other, C.systemIssueInactive, C.foreignWorkload, C.awaitingInformation, C.workload].map((c) => ({ ...c }));
      return body;
    },
  };
});

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const T0 = Date.parse(START_ISO);
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const iso = (ms) => new Date(ms).toISOString();

const SUBMIT = ACTION_LABELS.submitCoaching;
const SAVE = ACTION_LABELS.saveCoachingDraft;
const SUBMIT_PATH = `/api/evaluations/${EVAL_ID}/actions/submitCoaching`;
const SAVE_PATH = `/api/evaluations/${EVAL_ID}/actions/saveCoachingDraft`;
const NOW_OVERDUE = 'This stage is now overdue. Breach documentation is required.';
const DIALOG_QUESTION = 'Leave without saving?';
const BOOT_ORDER = ['Workload', 'Awaiting information', 'Other'];
const DELIVERED_ON = '2026-10-07';
const EXPLANATION = 'Coaching sessions were paused for the team offsite.';
const OTHER_REASON = 'The navigator was on leave until this morning.';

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

/** A saved coaching draft holding every field submitCoaching needs (G135: the panel starts from it). */
function savedDraft(extra = {}) {
  return {
    id: ulidId('HIS', 41),
    attemptNumber: 1,
    status: 'draft',
    notes: TEXT.coachingNotes,
    correctiveAction: TEXT.coachingCorrective,
    expectedImprovement: null,
    coachingDeliveredDate: DELIVERED_ON,
    supportingNotes: null,
    careNavigatorResponse: null,
    savedAtIso: '2026-10-07T17:00:00.000Z',
    submittedAtIso: null,
    submittedByUserId: null,
    ...extra,
  };
}

/** With Operations, the Operational Personnel user's Ops Coaching attempt due at `deadlineMs` (default an hour ago). */
function coachingDueAt(deadlineMs = T0 - HOUR, overrides = {}) {
  const coaching = storedAttempt({
    n: 3,
    stageType: 'ops_coaching',
    owner: PEOPLE.ops_personnel,
    startedAtIso: iso(deadlineMs - 9 * HOUR),
    dueSoonAtIso: iso(deadlineMs - 30 * MINUTE),
    deadlineIso: iso(deadlineMs),
    followUpAtIso: iso(deadlineMs + 24 * HOUR),
  });
  const base = withOperations();
  return withOperations({
    coachingResponse: savedDraft(),
    slaAttempts: [...base.slaAttempts.slice(0, -1), coaching],
    activeAttempt: activeAttemptOf(coaching),
    allowedActions: [entry('saveCoachingDraft'), entry('submitCoaching', { breach: deadlineMs < T0 })],
    ...overrides,
  });
}

/** The record after submitCoaching as the Operational Personnel user reads it: coaching delivered, no action left. */
function deliveredForCoach() {
  const base = coachingDueAt();
  const coaching = storedAttempt({
    n: 3,
    stageType: 'ops_coaching',
    owner: PEOPLE.ops_personnel,
    startedAtIso: base.slaAttempts.at(-1).startedAtIso,
    dueSoonAtIso: base.slaAttempts.at(-1).dueSoonAtIso,
    deadlineIso: base.slaAttempts.at(-1).deadlineIso,
    followUpAtIso: base.slaAttempts.at(-1).followUpAtIso,
    closedAtIso: START_ISO,
  });
  const verification = storedAttempt({ n: 4, stageType: 'qa_lead_verification', owner: PEOPLE.qa_lead, startedAtIso: START_ISO });
  return withOperations({
    version: 8,
    status: 'coaching_delivered',
    coachingResponse: savedDraft({ status: 'submitted', submittedAtIso: START_ISO, submittedByUserId: PEOPLE.ops_personnel.id }),
    slaAttempts: [...base.slaAttempts.slice(0, -1), coaching, verification],
    activeAttempt: activeAttemptOf(verification),
    allowedActions: [],
  });
}

// ---------------------------------------------------------------------------
// Harness

let user;

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  closeEvaluationPage();
  cleanup();
  user = undefined;
});

async function openCoaching(record, { submit = [], save = [] } = {}) {
  const page = await openEvaluationPage({ role: 'ops_personnel', records: [record] });
  if (submit.length > 0) page.fake.on('POST', SUBMIT_PATH, ...submit);
  if (save.length > 0) page.fake.on('POST', SAVE_PATH, ...save);
  user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
  // Testing Library's async wrapper advances fake timers only through a `jest` global.
  vi.stubGlobal('jest', { advanceTimersByTime: (ms) => vi.advanceTimersByTime(ms) });
  expect(coachingPanel(), 'the coaching panel').not.toBeNull();
  return page;
}

/** The coaching panel: the shortcut region holding the h2 "Coaching for {Care Navigator name}". */
function coachingPanel() {
  const heading = [...document.querySelectorAll('h2')].find((h) => h.textContent.trim().startsWith('Coaching for '));
  return heading?.closest('[data-shortcut-region]') ?? null;
}

function isDisabled(element) {
  return Boolean(element?.disabled) || element?.getAttribute('aria-disabled') === 'true';
}

function button(name) {
  return within(coachingPanel()).getByRole('button', { name });
}

function breachCategory(root = coachingPanel()) {
  return within(root).queryByRole('combobox', { name: /Breach category/i });
}

function explanation(root = coachingPanel()) {
  return within(root).queryByLabelText(/^Explanation/i);
}

function otherReason(root = coachingPanel()) {
  return within(root).queryByLabelText(/^Other reason/i);
}

function notes() {
  return within(coachingPanel()).getByLabelText(/^Coaching notes/i);
}

function unmetLines() {
  const list = coachingPanel().querySelector('[data-slot="unmet-requirements"]');
  return list ? [...list.querySelectorAll('li')].map((li) => li.textContent.trim()) : null;
}

async function optionLabels(control) {
  await user.click(control);
  await settle(5);
  const labels = screen.getAllByRole('option').map((o) => o.textContent.trim());
  await user.keyboard('{Escape}');
  await settle(5);
  return labels;
}

async function chooseCategory(label) {
  await user.click(breachCategory());
  await settle(10);
  await user.click(within(document.body).getByRole('option', { name: label }));
  await settle(20);
}

async function typeInto(control, text) {
  await user.clear(control);
  await user.type(control, text);
  await settle(10);
}

async function press(name) {
  await user.click(button(name));
  await settle(40);
}

function meta() {
  return { storeEpoch: STORE_EPOCH, storeRev: 43 };
}

// ---------------------------------------------------------------------------
// The fields

describe('the breach fields on the coaching panel', () => {
  // @spec UI-PAGE-PANEL-009, EVAL-ACTIONS-006
  it('shows the category and explanation for Submit coaching on an overdue Ops Coaching attempt, with no now-overdue notice', async () => {
    await openCoaching(coachingDueAt());

    expect(breachCategory(), 'breach category').not.toBeNull();
    expect(explanation(), 'explanation').not.toBeNull();
    expect(within(coachingPanel()).queryByText(NOW_OVERDUE), 'required at open, so no notice').toBeNull();
  });

  // @spec UI-PAGE-PANEL-009
  it('shows no breach fields while the Ops Coaching attempt is within its deadline', async () => {
    await openCoaching(coachingDueAt(T0 + HOUR));

    expect(breachCategory()).toBeNull();
    expect(explanation()).toBeNull();
  });

  // @spec UI-PAGE-PANEL-010, SLA-CATEGORY-010
  it("offers only the program's active breach categories, in order", async () => {
    await openCoaching(coachingDueAt());

    expect(await optionLabels(breachCategory())).toEqual(BOOT_ORDER);
  });

  // @spec UI-PAGE-PANEL-011
  it("shows the other-reason field only while the chosen category's kind is other", async () => {
    await openCoaching(coachingDueAt());
    expect(otherReason(), 'no category chosen').toBeNull();

    await chooseCategory('Workload');
    expect(otherReason(), 'a standard category').toBeNull();

    await chooseCategory('Other');
    expect(otherReason(), 'the Other category').not.toBeNull();

    await chooseCategory('Awaiting information');
    expect(otherReason(), 'back to a standard category').toBeNull();
  });

  // @spec UI-PAGE-BANNER-010
  it('shows the breach need inside the coaching panel and not as a page banner', async () => {
    await openCoaching(coachingDueAt());
    const panel = coachingPanel();
    expect(breachCategory(panel)).not.toBeNull();

    const outside = pageBanners().filter((b) => !panel.contains(b) && /breach/i.test(b.textContent ?? ''));
    expect(outside.map((b) => b.textContent), 'no page banner about breach documentation').toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// The primary button and the send

describe('Submit coaching with breach documentation', () => {
  // @spec UI-PAGE-PANEL-018, UI-PAGE-PANEL-038, EVAL-ACTIONS-006, SLA-CLOCK-009
  it('holds Submit coaching while the breach fields are empty, then sends the saved coaching fields with breach', async () => {
    const page = await openCoaching(coachingDueAt(), { submit: [reply(200, { data: deliveredForCoach(), meta: meta() })] });
    expect(isDisabled(button(SUBMIT)), 'breach fields empty').toBe(true);

    await chooseCategory('Other');
    await typeInto(explanation(), EXPLANATION);
    expect(isDisabled(button(SUBMIT)), 'Other with no other reason').toBe(true);
    await typeInto(otherReason(), OTHER_REASON);
    expect(isDisabled(button(SUBMIT))).toBe(false);
    await press(SUBMIT);

    const requests = page.fake.requestsTo('POST', SUBMIT_PATH);
    expect(requests).toHaveLength(1);
    expect(requests[0].body).toEqual(
      expect.objectContaining({
        baseVersion: 7,
        notes: TEXT.coachingNotes,
        correctiveAction: TEXT.coachingCorrective,
        coachingDeliveredDate: DELIVERED_ON,
        breach: expect.objectContaining({ breachCategoryId: CATEGORY.other.id, explanation: EXPLANATION, otherReason: OTHER_REASON }),
      }),
    );
    expect(page.fake.requestsTo('POST', SAVE_PATH), 'one intent per send').toHaveLength(0);
    expect(mainRegion().querySelector('[data-page-mode]')?.getAttribute('data-page-mode'), 'the returned record leaves coach mode').toBe('read');
    expect(screen.queryByRole('combobox', { name: /Breach category/i })).toBeNull();
  });

  // @spec UI-PAGE-PANEL-019
  it('lists each incomplete breach field beneath the disabled Submit coaching button, then drops the list once they are complete', async () => {
    await openCoaching(coachingDueAt());

    const primary = button(SUBMIT);
    expect(isDisabled(primary)).toBe(true);
    const list = coachingPanel().querySelector('[data-slot="unmet-requirements"]');
    expect(list, 'the unmet requirements list').not.toBeNull();
    expect(primary.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING, 'the list follows the button').toBeTruthy();
    const lines = unmetLines();
    expect(lines.some((l) => l.startsWith('Breach category:')), lines.join(' | ')).toBe(true);
    expect(lines).toContain(`Explanation: ${SHORT_EXPLANATION_MESSAGE}`);
    expect(lines.some((l) => /^Coaching notes/i.test(l)), 'the saved notes are valid, so not listed').toBe(false);

    await chooseCategory('Workload');
    await typeInto(explanation(), EXPLANATION);
    expect(isDisabled(button(SUBMIT))).toBe(false);
    expect(unmetLines(), 'no list once ready').toBeNull();
  });

  // @spec UI-PAGE-PANEL-018, UI-PAGE-PANEL-019
  it('keeps Submit coaching disabled with complete breach fields while the submitCoaching schema fails, listing the field', async () => {
    await openCoaching(coachingDueAt());
    await chooseCategory('Workload');
    await typeInto(explanation(), EXPLANATION);
    expect(isDisabled(button(SUBMIT)), 'ready with the saved fields').toBe(false);

    await user.clear(notes());
    await settle(10);

    expect(isDisabled(button(SUBMIT)), 'coaching notes are required by the request schema').toBe(true);
    const lines = unmetLines();
    expect(lines, 'the unmet requirements list').not.toBeNull();
    expect(lines.some((l) => /^Coaching notes/i.test(l)), lines.join(' | ')).toBe(true);
    expect(lines.some((l) => /^(Breach category|Explanation):/.test(l)), 'the breach fields are complete').toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Save coaching draft (G135)

describe('Save coaching draft on an overdue attempt', () => {
  // @spec UI-PAGE-PANEL-009, UI-PAGE-PANEL-038, EVAL-ACTIONS-006
  it('saves without breach documentation while the breach fields are empty: the draft action never needs it', async () => {
    const page = await openCoaching(coachingDueAt(), { save: [reply(200, { data: coachingDueAt(T0 - HOUR, { version: 8 }), meta: meta() })] });
    expect(breachCategory(), 'the breach fields serve Submit coaching').not.toBeNull();
    expect(isDisabled(button(SUBMIT)), 'Submit coaching waits for them').toBe(true);
    expect(isDisabled(button(SAVE)), 'Save coaching draft does not').toBe(false);

    await press(SAVE);

    const requests = page.fake.requestsTo('POST', SAVE_PATH);
    expect(requests).toHaveLength(1);
    expect(requests[0].body).toEqual(expect.objectContaining({ baseVersion: 7, notes: TEXT.coachingNotes }));
    expect(Object.hasOwn(requests[0].body, 'breach'), 'saveCoachingDraft carries no breach').toBe(false);
    expect(page.fake.requestsTo('POST', SUBMIT_PATH)).toHaveLength(0);
  });

  // @spec UI-PAGE-PANEL-038, EVAL-ACTIONS-006
  it('never sends typed breach values with the draft, keeps them in the panel after the save, and keeps the panel dirty', async () => {
    const saved = coachingDueAt(T0 - HOUR, { version: 8, coachingResponse: savedDraft({ savedAtIso: START_ISO }) });
    const page = await openCoaching(coachingDueAt(), {
      save: [reply(200, { data: saved, meta: meta() })],
      submit: [reply(200, { data: deliveredForCoach(), meta: meta() })],
    });
    await chooseCategory('Workload');
    await typeInto(explanation(), EXPLANATION);

    await press(SAVE);

    const drafts = page.fake.requestsTo('POST', SAVE_PATH);
    expect(drafts).toHaveLength(1);
    expect(Object.hasOwn(drafts[0].body, 'breach'), 'saveCoachingDraft carries no breach').toBe(false);
    expect(JSON.stringify(drafts[0].body)).not.toContain(EXPLANATION);

    // Still coach mode on the saved version, the breach values kept.
    expect(coachingPanel(), 'the coaching panel stays').not.toBeNull();
    expect(explanation()).toHaveValue(EXPLANATION);
    expect(breachCategory(), 'the chosen category').toHaveTextContent(/Workload/);

    // The panel stays dirty while the breach values are non-empty.
    await page.navigateTo('#/work');
    const guard = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].find((d) => d.textContent.includes(DIALOG_QUESTION));
    expect(guard, 'the unsaved-changes dialog').toBeDefined();
    await user.click(within(guard).getByRole('button', { name: 'Stay' }));
    await settle(40);

    // The kept values go with Submit coaching on the saved version.
    await press(SUBMIT);
    const submits = page.fake.requestsTo('POST', SUBMIT_PATH);
    expect(submits).toHaveLength(1);
    expect(submits[0].body.baseVersion).toBe(8);
    expect(submits[0].body.breach).toEqual(expect.objectContaining({ breachCategoryId: CATEGORY.workload.id, explanation: EXPLANATION }));
  });
});

// ---------------------------------------------------------------------------
// The preserved text when Submit coaching is lost with breach values typed

describe('the preserved text of a coaching panel with breach fields', () => {
  // @spec UI-PAGE-KEEP-012
  it('lists the breach category by its label, the explanation and the other reason by their field labels, and the delivered date in words', async () => {
    const message = 'Test Ops Personnel Two now owns this stage.';
    const page = await openCoaching(coachingDueAt(), { submit: [replyError(403, 'NOT_CURRENT_OWNER', message)] });
    page.server.records.set(EVAL_ID, { ...coachingDueAt(), version: 8, allowedActions: [] });
    await chooseCategory('Other');
    await typeInto(explanation(), EXPLANATION);
    await typeInto(otherReason(), OTHER_REASON);

    await press(SUBMIT);

    const copy = [...coachingPanel().querySelectorAll('button')].find((b) => b.textContent.trim() === 'Copy text');
    expect(copy, 'the PreservedText block').toBeDefined();
    const text = copy.closest('section, div[role="region"], div').parentElement.textContent;
    expect(text).toContain(`Coaching notes: ${TEXT.coachingNotes}`);
    expect(text).toContain('Coaching delivered on: Oct 7, 2026');
    expect(text).not.toContain(DELIVERED_ON);
    expect(text).toContain('Breach category: Other');
    expect(text).toContain(`Explanation: ${EXPLANATION}`);
    expect(text).toContain(`Other reason: ${OTHER_REASON}`);
  });
});
