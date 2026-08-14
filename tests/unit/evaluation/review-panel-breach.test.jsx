// App-level tests for the breach documentation half of the review decision
// panel (build slice 5, sub-slice 5b, area A3): the breach fields on
// src/evaluation/panels/ReviewPanel.jsx (through the shared
// src/evaluation/ActionPanel.jsx) for Close, not escalated, Return for rework
// and Assign to Operations on a submitted evaluation whose QA Lead Review
// attempt is overdue; the categories offered; the other-reason field; the
// need shown inside the panel, not as a page banner; the send carrying
// `breach`; a 422 BREACH_DOCUMENTATION_REQUIRED shown in place; and a 2xx
// whose server result says no breach was needed. The rechecks of
// actionRequirements while the panel is open are
// review-panel-requirements.test.jsx.
//
// Staged under tests/_pending/unit/evaluation/; the 5b pre-flight moves it
// unchanged to tests/unit/evaluation/, so the imports and vi.mock paths below
// are relative to that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md (Action
// Panels items 4 and 7, the Review row; Banners: an action panel's breach
// need shows inside the panel; Results, Errors, and Conflicts: the 2xx and
// BREACH_DOCUMENTATION_REQUIRED rows), the SLA design (Breach Documentation;
// Breach categories: active ones in `order`), the data-platform design
// (a domain computation run in both places: the server result is
// authoritative and stored, the browser result a preview) and decision G120
// in docs/research/slice5/decisions-5.md (the review panel half lands in
// slice 5; coaching and verification in 6, Reassign in 7, Reopen in 10, so
// every ID cited here stays partial).
//
// Module contract (G100, G120; the plan notes of 5b areas A1 and A3):
//   ReviewPanel({ evaluation, action, host, onDone }) renders ActionPanel,
//   which reuses BreachFields({ programCode, categories, value, onChange,
//   errors, notice }) and useActionRequirements(evaluation, action)
//   unchanged; one intent per send to
//   `POST /api/evaluations/:id/actions/<action>` with `{ baseVersion,
//   ...inputs, breach? }`; results through handleActionResult.
//
// DOM contract (with ActionPanel.test.jsx, ReviewPanel.test.jsx and
// useActionRequirements.test.jsx):
//   - the review panel is the element marked `data-shortcut-region` holding
//     the h2 "Review decision" (on the page at 1280 px, the right column);
//   - with several allowed actions, a RadioGroup of action cards whose
//     accessible names start with the ACTION_LABELS label;
//   - the comment is a Textarea labelled "Comment";
//   - the primary button is named for the action (ACTION_LABELS), disabled
//     (disabled or aria-disabled) while the inputs are incomplete;
//   - the breach fields are the combobox "Breach category", the Textarea
//     "Explanation" and, for a category of kind `other`, "Other reason";
//   - the page mode is the `data-page-mode` attribute in main.
//
// The App is the black box: tests/helpers/ui/evaluation-projections.js
// openEvaluationPage serves the record read; each test scripts the action
// route on the returned fake. Fake timers at START_ISO (Thursday 2026-10-08
// 12:00 EDT). The bootstrap's breach categories are HAVEN's three active
// ones plus an inactive HAVEN category and a NOVA category, out of order
// (vi.mock of bootstrapWithDirectory below), so the offered list proves the
// program, active and order rules.
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is fictional.

import { cleanup, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { ACTION_LABELS } from '../../../src/ui/labels.js';
import { reply, START_ISO, STORE_EPOCH } from '../../helpers/server/boot-fake-api.js';
import { BREACH_REQUIRED_MESSAGE, CATEGORY, SHORT_EXPLANATION_MESSAGE } from '../../helpers/server/sla-close-fixtures.js';
import { settle } from '../../helpers/server/signin-app-harness.js';
import {
  activeAttemptOf,
  closedRecord,
  closeEvaluationPage,
  EVAL_ID,
  mainRegion,
  openEvaluationPage,
  pageBanners,
  storedAttempt,
  submittedForReview,
  TEXT,
} from '../../helpers/ui/evaluation-projections.js';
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

// Transform the App's module graph once before the first test, outside any test's time limit: renderApp
// re-imports the App after vi.resetModules, which then reuses the transformed modules.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const T0 = Date.parse(START_ISO);
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const iso = (ms) => new Date(ms).toISOString();

const CLOSE = ACTION_LABELS.closeNotEscalated;
const RETURN = ACTION_LABELS.returnForRework;
const ASSIGN = ACTION_LABELS.assignToOperations;
const CLOSE_PATH = `/api/evaluations/${EVAL_ID}/actions/closeNotEscalated`;
const NOW_OVERDUE = 'This stage is now overdue. Breach documentation is required.';
const BOOT_ORDER = ['Workload', 'Awaiting information', 'Other'];
const EXPLANATION = 'Queue volume exceeded capacity for the day.';
const OTHER_REASON = 'Vendor outage blocked call recording access.';
const COMMENT_MESSAGE = 'Give a comment of at least 10 characters.';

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

/** The three review actions as the server reads them for a QA Lead; `overdue` sets `requires.breach`. */
function reviewActions({ overdue }) {
  return [
    entry('closeNotEscalated', { comment: true, breach: overdue }, 10),
    entry('returnForRework', { reason: true, returnReasonCodes: true, breach: overdue }),
    entry('assignToOperations', { instructions: true, breach: overdue }),
  ];
}

/** Submitted for review, its pool QA Lead Review attempt due at `deadlineMs` (default an hour ago). */
function reviewDueAt(deadlineMs = T0 - HOUR, overrides = {}) {
  const review = storedAttempt({
    n: 2,
    stageType: 'qa_lead_review',
    owner: null,
    startedAtIso: iso(deadlineMs - 9 * HOUR),
    dueSoonAtIso: iso(deadlineMs - 30 * MINUTE),
    deadlineIso: iso(deadlineMs),
    followUpAtIso: iso(deadlineMs + 24 * HOUR),
  });
  const base = submittedForReview();
  return submittedForReview({
    slaAttempts: [base.slaAttempts[0], review],
    activeAttempt: activeAttemptOf(review),
    allowedActions: reviewActions({ overdue: deadlineMs < T0 }),
    ...overrides,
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

async function openReview(record, { responders = [] } = {}) {
  const page = await openEvaluationPage({ role: 'qa_lead', records: [record] });
  if (responders.length > 0) page.fake.on('POST', CLOSE_PATH, ...responders);
  user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
  // Testing Library's async wrapper advances fake timers only through a `jest` global (as openScoringForm installs it).
  vi.stubGlobal('jest', { advanceTimersByTime: (ms) => vi.advanceTimersByTime(ms) });
  expect(reviewPanel(), 'the review decision panel').not.toBeNull();
  return page;
}

/** The review panel: the shortcut region holding the h2 "Review decision". */
function reviewPanel() {
  const heading = [...document.querySelectorAll('h2')].find((h) => h.textContent.trim() === 'Review decision');
  return heading?.closest('[data-shortcut-region]') ?? null;
}

function isDisabled(element) {
  return Boolean(element?.disabled) || element?.getAttribute('aria-disabled') === 'true';
}

async function chooseAction(name) {
  const card = within(reviewPanel()).queryByRole('radio', { name: new RegExp(`^${name}`) });
  if (card && card.getAttribute('aria-checked') !== 'true' && !card.checked) await user.click(card);
  await settle(20);
}

function primaryButton(name) {
  return within(reviewPanel()).getByRole('button', { name });
}

function breachCategory(root = reviewPanel()) {
  return within(root).queryByRole('combobox', { name: /Breach category/i });
}

function explanation(root = reviewPanel()) {
  return within(root).queryByLabelText(/^Explanation/i);
}

function otherReason(root = reviewPanel()) {
  return within(root).queryByLabelText(/^Other reason/i);
}

function comment() {
  return within(reviewPanel()).getByLabelText(/^Comment/i);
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

async function send(name) {
  await user.click(primaryButton(name));
  await settle(40);
}

function sent(page) {
  return page.fake.requestsTo('POST', CLOSE_PATH);
}

function meta() {
  return { storeEpoch: STORE_EPOCH, storeRev: 43 };
}

// ---------------------------------------------------------------------------
// The fields

describe('the breach fields on the review panel', () => {
  // @spec UI-PAGE-PANEL-009, EVAL-ACTIONS-006
  it('shows the category and explanation for each review action that closes the overdue QA Lead Review attempt, with no now-overdue notice', async () => {
    await openReview(reviewDueAt());

    for (const name of [CLOSE, RETURN, ASSIGN]) {
      await chooseAction(name);
      expect(breachCategory(), `${name}: breach category`).not.toBeNull();
      expect(explanation(), `${name}: explanation`).not.toBeNull();
      expect(within(reviewPanel()).queryByText(NOW_OVERDUE), `${name}: required at open, so no notice`).toBeNull();
    }
  });

  // @spec UI-PAGE-PANEL-009
  it('shows no breach fields while the QA Lead Review attempt is within its deadline', async () => {
    await openReview(reviewDueAt(T0 + HOUR));

    for (const name of [CLOSE, RETURN, ASSIGN]) {
      await chooseAction(name);
      expect(breachCategory(), name).toBeNull();
      expect(explanation(), name).toBeNull();
    }
  });

  // @spec UI-PAGE-PANEL-010, SLA-CATEGORY-010
  it("offers only the program's active breach categories, in order", async () => {
    await openReview(reviewDueAt());
    await chooseAction(CLOSE);

    expect(await optionLabels(breachCategory())).toEqual(BOOT_ORDER);
  });

  // @spec UI-PAGE-PANEL-011
  it("shows the other-reason field only while the chosen category's kind is other", async () => {
    await openReview(reviewDueAt());
    await chooseAction(CLOSE);
    expect(otherReason(), 'no category chosen').toBeNull();

    await chooseCategory('Workload');
    expect(otherReason(), 'a standard category').toBeNull();

    await chooseCategory('Other');
    expect(otherReason(), 'the Other category').not.toBeNull();

    await chooseCategory('Awaiting information');
    expect(otherReason(), 'back to a standard category').toBeNull();
  });

  // @spec UI-PAGE-BANNER-010
  it('shows the breach need inside the panel and not as a page banner', async () => {
    await openReview(reviewDueAt());
    await chooseAction(CLOSE);
    const panel = reviewPanel();
    expect(breachCategory(panel)).not.toBeNull();

    const outside = pageBanners().filter((b) => !panel.contains(b) && /breach/i.test(b.textContent ?? ''));
    expect(outside.map((b) => b.textContent), 'no page banner about breach documentation').toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Sending

describe('sending with breach documentation', () => {
  // @spec EVAL-ACTIONS-006, UI-PAGE-PANEL-038, UI-PAGE-PANEL-018
  it('holds Close, not escalated while the breach fields are empty, then sends breach with the comment', async () => {
    const page = await openReview(reviewDueAt(), { responders: [reply(200, { data: closedRecord({ version: 8 }), meta: meta() })] });
    await chooseAction(CLOSE);
    await typeInto(comment(), TEXT.notEscalatedComment);
    expect(isDisabled(primaryButton(CLOSE)), 'breach fields empty').toBe(true);

    await chooseCategory('Other');
    await typeInto(explanation(), EXPLANATION);
    await typeInto(otherReason(), OTHER_REASON);
    expect(isDisabled(primaryButton(CLOSE))).toBe(false);
    await send(CLOSE);

    const requests = sent(page);
    expect(requests).toHaveLength(1);
    expect(requests[0].body).toEqual(
      expect.objectContaining({
        baseVersion: 7,
        comment: TEXT.notEscalatedComment,
        breach: expect.objectContaining({ breachCategoryId: CATEGORY.other.id, explanation: EXPLANATION, otherReason: OTHER_REASON }),
      }),
    );
  });

  // @spec UI-PAGE-PANEL-019
  it('lists each incomplete breach field beneath the disabled button, then drops the list once they are complete', async () => {
    await openReview(reviewDueAt());
    await chooseAction(CLOSE);
    await typeInto(comment(), TEXT.notEscalatedComment);

    const button = primaryButton(CLOSE);
    expect(isDisabled(button), 'breach fields empty').toBe(true);
    const list = reviewPanel().querySelector('[data-slot="unmet-requirements"]');
    expect(list, 'the unmet requirements list').not.toBeNull();
    expect(button.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING, 'the list follows the button').toBeTruthy();
    const lines = [...list.querySelectorAll('li')].map((li) => li.textContent.trim());
    expect(lines.some((l) => l.startsWith('Breach category:')), lines.join(' | ')).toBe(true);
    expect(lines).toContain(`Explanation: ${SHORT_EXPLANATION_MESSAGE}`);
    expect(lines.some((l) => l.startsWith('Comment')), 'the valid comment is not listed').toBe(false);

    await chooseCategory('Workload');
    await typeInto(explanation(), EXPLANATION);
    expect(isDisabled(primaryButton(CLOSE))).toBe(false);
    expect(reviewPanel().querySelector('[data-slot="unmet-requirements"]'), 'no list once ready').toBeNull();
  });

  // @spec UI-PAGE-PANEL-018, UI-PAGE-PANEL-019
  it('keeps the button disabled for the Other category with an explanation and no other reason, listing "Other reason: ..." beneath it', async () => {
    await openReview(reviewDueAt());
    await chooseAction(CLOSE);
    await typeInto(comment(), TEXT.notEscalatedComment);
    await chooseCategory('Other');
    await typeInto(explanation(), EXPLANATION);

    const button = primaryButton(CLOSE);
    expect(isDisabled(button), 'Other with no other reason').toBe(true);
    const list = reviewPanel().querySelector('[data-slot="unmet-requirements"]');
    expect(list, 'the unmet requirements list').not.toBeNull();
    const lines = [...list.querySelectorAll('li')].map((li) => li.textContent.trim());
    expect(lines).toEqual(['Other reason: Explain the Other reason in at least 10 characters.']);

    await typeInto(otherReason(), OTHER_REASON);
    expect(isDisabled(primaryButton(CLOSE)), 'ready once the other reason is given').toBe(false);
    expect(reviewPanel().querySelector('[data-slot="unmet-requirements"]'), 'no list once ready').toBeNull();
  });

  // @spec SLA-BREACH-019, DATA-DOMAIN-009
  it('takes the server result when it says no breach was needed: the record is replaced, the breach fields cleared and the attempt shown compliant', async () => {
    // The browser run judged the attempt overdue; the server closed it compliant with breach null.
    const closed = closedRecord({ version: 8 });
    expect(closed.slaAttempts.at(-1)).toEqual(expect.objectContaining({ stageType: 'qa_lead_review', outcome: 'compliant', breach: null }));
    await openReview(reviewDueAt(), { responders: [reply(200, { data: closed, meta: meta() })] });
    await chooseAction(CLOSE);
    await typeInto(comment(), TEXT.notEscalatedComment);
    await chooseCategory('Workload');
    await typeInto(explanation(), EXPLANATION);

    await send(CLOSE);

    expect(mainRegion().querySelector('[data-page-mode]')?.getAttribute('data-page-mode')).toBe('read');
    expect(screen.queryByRole('combobox', { name: /Breach category/i })).toBeNull();
    expect(screen.queryByLabelText(/^Explanation/i)).toBeNull();
    expect(document.body.textContent, 'the typed explanation is not kept anywhere').not.toContain(EXPLANATION);
    const sla = mainRegion().querySelector('#sla');
    expect(sla, 'the SLA attempts section').not.toBeNull();
    // A closed attempt reads as the stepper's closed text with the "business" suffix (evaluation-page design, Record Column, SLA attempts).
    const reviewRow = [...sla.querySelectorAll('tbody tr')].find((row) => (row.textContent ?? '').includes('QA Lead Review'));
    expect(reviewRow?.textContent, 'the stored outcome of the server result').toMatch(/Met: .* business/);
    expect(sla.textContent).not.toMatch(/Missed:/);
  });
});

// ---------------------------------------------------------------------------
// 422 BREACH_DOCUMENTATION_REQUIRED

function breachRequired(record, { fields, categories }) {
  const attempt = record.slaAttempts.at(-1);
  return reply(422, {
    error: {
      code: 'BREACH_DOCUMENTATION_REQUIRED',
      message: BREACH_REQUIRED_MESSAGE,
      fields,
      details: {
        requestId: 'req-review-breach',
        attemptId: attempt.id,
        stageType: 'qa_lead_review',
        deadlineIso: attempt.deadlineIso,
        breachedAtIso: attempt.deadlineIso,
        categories,
      },
    },
  });
}

describe('422 BREACH_DOCUMENTATION_REQUIRED', () => {
  // @spec UI-PAGE-ERR-013, UI-PAGE-ERR-014, EVAL-ACTIONS-007, SLA-BREACH-017, DATA-DOMAIN-009
  it('shows the breach fields in place with the categories from details and every field message, keeping the typed comment, then sends breach', async () => {
    // The browser run sees the attempt within its deadline; the server's judgement wins.
    const record = reviewDueAt(T0 + HOUR);
    const staffing = { id: 'BRC-01JZZZZZZZZZZZZZZZZZZZZZZZ', label: 'Staffing gap', order: 1, kind: 'standard' };
    const error = breachRequired(record, {
      fields: { 'breach.breachCategoryId': 'Choose one of the active breach categories.', 'breach.explanation': SHORT_EXPLANATION_MESSAGE, comment: COMMENT_MESSAGE },
      categories: [{ id: CATEGORY.other.id, label: 'Other', order: 3, kind: 'other' }, staffing],
    });
    const page = await openReview(record, { responders: [error, reply(200, { data: closedRecord({ version: 8 }), meta: meta() })] });
    await chooseAction(CLOSE);
    await typeInto(comment(), TEXT.notEscalatedComment);
    expect(breachCategory()).toBeNull();

    await send(CLOSE);

    const panel = reviewPanel();
    expect(panel, 'the panel stays').not.toBeNull();
    expect(breachCategory(panel), 'breach fields in place').not.toBeNull();
    expect(explanation(panel)).not.toBeNull();
    expect(within(panel).getByText('Choose one of the active breach categories.')).toBeInTheDocument();
    expect(within(panel).getByText(SHORT_EXPLANATION_MESSAGE)).toBeInTheDocument();
    expect(within(panel).getAllByText(COMMENT_MESSAGE).length, 'the other field messages render too').toBeGreaterThan(0);
    expect(comment()).toHaveValue(TEXT.notEscalatedComment);
    expect(await optionLabels(breachCategory()), 'the categories from details, in order').toEqual(['Staffing gap', 'Other']);

    await chooseCategory('Staffing gap');
    await typeInto(explanation(), EXPLANATION);
    await send(CLOSE);

    const requests = sent(page);
    expect(requests).toHaveLength(2);
    expect(requests[1].body.breach).toEqual(expect.objectContaining({ breachCategoryId: staffing.id, explanation: EXPLANATION }));
    expect(requests[1].body.comment).toBe(TEXT.notEscalatedComment);
  });

  // @spec UI-PAGE-ERR-013, EVAL-ACTIONS-007, SLA-BREACH-017
  it('shows the messages at the breach fields already shown, keeping every entered value', async () => {
    const record = reviewDueAt();
    const error = breachRequired(record, {
      fields: { 'breach.breachCategoryId': 'Choose one of the active breach categories.' },
      categories: [{ id: CATEGORY.awaitingInformation.id, label: 'Awaiting information', order: 2, kind: 'standard' }],
    });
    await openReview(record, { responders: [error] });
    await chooseAction(CLOSE);
    await typeInto(comment(), TEXT.notEscalatedComment);
    await chooseCategory('Workload');
    await typeInto(explanation(), EXPLANATION);

    await send(CLOSE);

    const panel = reviewPanel();
    expect(within(panel).getByText('Choose one of the active breach categories.')).toBeInTheDocument();
    expect(breachCategory(panel)).toHaveAttribute('aria-invalid', 'true');
    expect(explanation(panel)).toHaveValue(EXPLANATION);
    expect(comment()).toHaveValue(TEXT.notEscalatedComment);
  });
});
