// App-level tests for the actionRequirements rechecks of the review decision
// panel (build slice 5, sub-slice 5b, area A3): while
// src/evaluation/panels/ReviewPanel.jsx is open, the client runs SLA's
// actionRequirements(evaluation, action, actor, now, directory) for the
// chosen action with the signed-in QA Lead, server time and the bootstrap
// user directory, re-runs it every 30 seconds, on window focus and at the
// open QA Lead Review attempt's deadlineIso, shows the breach fields and the
// now-overdue notice without a reload, flips the overdue comment rule of
// Close, not escalated together with them, and runs it once more at send
// time. The breach fields, categories, sends and 422 handling are
// review-panel-breach.test.jsx; the hook alone is useActionRequirements.test.jsx.
//
// Staged under tests/_pending/unit/evaluation/; the 5b pre-flight moves it
// unchanged to tests/unit/evaluation/, so the imports and vi.mock paths below
// are relative to that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md (Action
// Panels item 4: the inputs of the client run, the schedule, "This stage is
// now overdue. Breach documentation is required.", the send-time run; the
// Review row: the comment required, with at least 10 characters, when the
// latest run reports `comment`: High, Critical or overdue; item 3: hints
// from the latest run's `minLength`), the SLA design (the client clock rules
// SLA-CLOCK-002 to 004, 009, 011) and decision G120 in
// docs/research/slice5/decisions-5.md (the review panel half lands in slice
// 5; the other surfaces join in slices 6, 7 and 10, and every ID cited here
// is [x]).
//
// Module contract (G100, G120; the plan notes of 5b areas A1 and A3): the
// panel reuses useActionRequirements(evaluation, action) and BreachFields
// unchanged. SLA's actionRequirements is wrapped in a vi.fn spy; renderApp
// re-imports the App after vi.resetModules, so each test reads the spy the
// App uses through a dynamic import after the page opens.
//
// DOM contract: as review-panel-breach.test.jsx (the panel is the
// `data-shortcut-region` element holding the h2 "Review decision"; action
// cards are radios named from ACTION_LABELS; the comment is "Comment"; the
// primary button is named for the action; the breach fields are "Breach
// category", "Explanation" and "Other reason").
//
// Fake timers at START_ISO (Thursday 2026-10-08 12:00 EDT). Vitest project
// 'ui' (jsdom). Test data only: every name and ID is fictional.

import { act, cleanup, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { ACTION_LABELS } from '../../../src/ui/labels.js';
import { advance, reply, START_ISO, STORE_EPOCH } from '../../helpers/server/boot-fake-api.js';
import { CATEGORY } from '../../helpers/server/sla-close-fixtures.js';
import { settle } from '../../helpers/server/signin-app-harness.js';
import {
  activeAttemptOf,
  closedRecord,
  closeEvaluationPage,
  DIRECTORY,
  EVAL_ID,
  openEvaluationPage,
  PEOPLE,
  storedAttempt,
  submittedForReview,
  TEXT,
} from '../../helpers/ui/evaluation-projections.js';
import { authMeFor, bootstrapWithDirectory } from '../../helpers/ui/work-item-fixtures.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';

vi.mock('../../../src/domain/sla.js', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, actionRequirements: vi.fn(actual.actionRequirements) };
});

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

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit: renderApp
// re-imports the App after vi.resetModules, which then reuses the transformed modules.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const T0 = Date.parse(START_ISO);
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const iso = (ms) => new Date(ms).toISOString();
const instantOf = (now) => (typeof now === 'number' ? now : Date.parse(now));

const CLOSE = ACTION_LABELS.closeNotEscalated;
const CLOSE_PATH = `/api/evaluations/${EVAL_ID}/actions/closeNotEscalated`;
const NOW_OVERDUE = 'This stage is now overdue. Breach documentation is required.';
const EXPLANATION = 'Queue volume exceeded capacity for the day.';
const SHORT_COMMENT = 'Fine.';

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
 * Submitted for review, its pool QA Lead Review attempt due at `deadlineMs`,
 * read at START_ISO. `severity` is the attempt's effectiveSeveritySnapshot
 * (the review fixtures default to high, which always needs the comment).
 */
function reviewDueAt(deadlineMs, { severity = 'high', ...overrides } = {}) {
  const review = {
    ...storedAttempt({
      n: 2,
      stageType: 'qa_lead_review',
      owner: null,
      startedAtIso: iso(deadlineMs - 9 * HOUR),
      dueSoonAtIso: iso(deadlineMs - 30 * MINUTE),
      deadlineIso: iso(deadlineMs),
      followUpAtIso: iso(deadlineMs + 24 * HOUR),
    }),
    effectiveSeveritySnapshot: severity,
  };
  const overdue = deadlineMs < T0;
  const commentRequired = overdue || severity === 'high' || severity === 'critical';
  const base = submittedForReview();
  return submittedForReview({
    effectiveSeverity: severity,
    slaAttempts: [base.slaAttempts[0], review],
    activeAttempt: activeAttemptOf(review),
    allowedActions: [
      entry('closeNotEscalated', { comment: commentRequired, breach: overdue }, commentRequired ? 10 : null),
      entry('returnForRework', { reason: true, returnReasonCodes: true, breach: overdue }),
      entry('assignToOperations', { instructions: true, breach: overdue }),
    ],
    ...overrides,
  });
}

// ---------------------------------------------------------------------------
// Harness

let user;
let actionRequirements;

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  closeEvaluationPage();
  cleanup();
  user = undefined;
  actionRequirements = undefined;
});

async function openReview(record, { responders = [] } = {}) {
  const page = await openEvaluationPage({ role: 'qa_lead', records: [record] });
  if (responders.length > 0) page.fake.on('POST', CLOSE_PATH, ...responders);
  ({ actionRequirements } = await import('../../../src/domain/sla.js'));
  user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
  // Testing Library's async wrapper advances fake timers only through a `jest` global (as openScoringForm installs it).
  vi.stubGlobal('jest', { advanceTimersByTime: (ms) => vi.advanceTimersByTime(ms) });
  expect(reviewPanel(), 'the review decision panel').not.toBeNull();
  return page;
}

function reviewPanel() {
  const heading = [...document.querySelectorAll('h2')].find((h) => h.textContent.trim() === 'Review decision');
  return heading?.closest('[data-shortcut-region]') ?? null;
}

function isDisabled(element) {
  return Boolean(element?.disabled) || element?.getAttribute('aria-disabled') === 'true';
}

async function chooseClose() {
  const card = within(reviewPanel()).queryByRole('radio', { name: new RegExp(`^${CLOSE}`) });
  if (card && card.getAttribute('aria-checked') !== 'true' && !card.checked) await user.click(card);
  await settle(20);
}

function closeButton() {
  return within(reviewPanel()).getByRole('button', { name: CLOSE });
}

function breachCategory() {
  return within(reviewPanel()).queryByRole('combobox', { name: /Breach category/i });
}

function explanation() {
  return within(reviewPanel()).queryByLabelText(/^Explanation/i);
}

function comment() {
  return within(reviewPanel()).getByLabelText(/^Comment/i);
}

async function typeInto(control, text) {
  await user.clear(control);
  await user.type(control, text);
  await settle(10);
}

async function fillBreach() {
  await user.click(breachCategory());
  await settle(10);
  await user.click(within(document.body).getByRole('option', { name: 'Workload' }));
  await settle(20);
  await typeInto(explanation(), EXPLANATION);
}

async function passTime(ms) {
  await act(async () => {
    await advance(ms);
  });
  await settle(20);
}

async function focusWindow() {
  await act(async () => {
    window.dispatchEvent(new FocusEvent('focus'));
  });
  await settle(20);
}

/** The spy's calls for Close, not escalated, in order. */
function closeRuns() {
  return actionRequirements.mock.calls.filter((call) => call[1] === 'closeNotEscalated');
}

function meta() {
  return { storeEpoch: STORE_EPOCH, storeRev: 43 };
}

// ---------------------------------------------------------------------------

describe('the inputs of the client run', () => {
  // @spec UI-PAGE-PANEL-009, SLA-CLOCK-002, SLA-CLOCK-011
  it('runs actionRequirements for the chosen action with the signed-in QA Lead, server time and the bootstrap user directory', async () => {
    const deadline = T0 + HOUR;
    const page = await openReview(reviewDueAt(deadline));
    await chooseClose();
    expect(breachCategory(), 'within the deadline by the browser clock').toBeNull();

    // Server time runs two hours ahead of the browser clock: past the deadline.
    await page.emitHeartbeat(2 * HOUR);

    expect(breachCategory(), 'judged by server time, not the raw browser clock').not.toBeNull();
    const [evaluation, action, actor, now, directory] = closeRuns().at(-1);
    expect(evaluation.id).toBe(EVAL_ID);
    expect(action).toBe('closeNotEscalated');
    expect(actor).toEqual(expect.objectContaining({ id: PEOPLE.qa_lead.id, role: 'qa_lead' }));
    expect(instantOf(now)).toBeGreaterThanOrEqual(T0 + 2 * HOUR - SECOND);
    expect(instantOf(now)).toBeLessThan(T0 + 2 * HOUR + 10 * SECOND);
    const users = bootstrapWithDirectory(authMeFor('qa_lead'), DIRECTORY).data.users;
    expect(Array.isArray(directory), 'the directory projection, not undefined').toBe(true);
    for (const u of users) {
      expect(directory, u.id).toContainEqual(expect.objectContaining({ id: u.id, role: u.role, status: u.status, programCodes: u.programCodes }));
    }
  });
});

describe('re-runs while the panel is open', () => {
  // @spec UI-PAGE-PANEL-012, EVAL-ACTIONS-005, SLA-CLOCK-003
  it('shows the breach fields at the next 30-second run after the clock passes the deadline', async () => {
    const deadline = T0 + 10 * MINUTE;
    await openReview(reviewDueAt(deadline));
    await chooseClose();
    vi.setSystemTime(new Date(deadline + SECOND));
    expect(breachCategory()).toBeNull();

    await passTime(30 * SECOND);

    expect(breachCategory(), 'without a reload').not.toBeNull();
    expect(explanation()).not.toBeNull();
  });

  // @spec UI-PAGE-PANEL-013, EVAL-ACTIONS-005, SLA-CLOCK-003
  it('shows the breach fields when the window regains focus after the deadline', async () => {
    const deadline = T0 + 10 * MINUTE;
    await openReview(reviewDueAt(deadline));
    await chooseClose();
    vi.setSystemTime(new Date(deadline + SECOND));
    expect(breachCategory()).toBeNull();

    await focusWindow();

    expect(breachCategory()).not.toBeNull();
  });

  // @spec UI-PAGE-PANEL-012, UI-PAGE-PANEL-014, SLA-CLOCK-004, EVAL-ACTIONS-005
  it("shows the breach fields and the notice at the attempt's deadline, before the next 30-second mark, keeping the typed comment", async () => {
    const deadline = T0 + 20 * SECOND;
    const page = await openReview(reviewDueAt(deadline));
    await chooseClose();
    await typeInto(comment(), TEXT.notEscalatedComment);
    const reads = page.recordRequests().length;

    await passTime(20 * SECOND - 10);
    expect(breachCategory(), 'not before the deadline').toBeNull();
    await passTime(20);

    const panel = reviewPanel();
    expect(breachCategory(), 'breach fields without a reload').not.toBeNull();
    expect(explanation()).not.toBeNull();
    expect(within(panel).getByText(NOW_OVERDUE)).toBeInTheDocument();
    expect(comment()).toHaveValue(TEXT.notEscalatedComment);
    expect(page.recordRequests().length, 'no refetch').toBe(reads);
  });

  // @spec SLA-CLOCK-003, SLA-CLOCK-004
  it('flips the overdue comment rule of Close, not escalated together with the breach fields at the deadline', async () => {
    const deadline = T0 + 20 * SECOND;
    await openReview(reviewDueAt(deadline, { severity: 'medium' }));
    await chooseClose();
    await typeInto(comment(), SHORT_COMMENT);
    expect(isDisabled(closeButton()), 'a medium review within its deadline takes a short comment').toBe(false);
    expect(within(reviewPanel()).queryByText(/at least 10 characters/i)).toBeNull();

    await passTime(20 * SECOND + 10);

    expect(breachCategory(), 'the breach fields appear').not.toBeNull();
    await fillBreach();
    expect(isDisabled(closeButton()), 'the overdue comment now needs 10 characters').toBe(true);
    expect(within(reviewPanel()).getAllByText(/at least 10 characters/i).length).toBeGreaterThan(0);
    expect(comment(), 'the typed comment is kept').toHaveValue(SHORT_COMMENT);

    await typeInto(comment(), TEXT.notEscalatedComment);
    expect(isDisabled(closeButton())).toBe(false);
  });

  // @spec SLA-CLOCK-004
  it('shows no now-overdue notice when the attempt was already overdue when the panel opened', async () => {
    await openReview(reviewDueAt(T0 - HOUR));
    await chooseClose();

    expect(breachCategory()).not.toBeNull();
    expect(within(reviewPanel()).queryByText(NOW_OVERDUE)).toBeNull();
  });
});

describe('the send-time run', () => {
  // @spec UI-PAGE-PANEL-038, SLA-CLOCK-009, EVAL-ACTIONS-005
  it('runs once more at send time: does not send while the newly required breach fields are empty, then sends breach', async () => {
    const deadline = T0 + 10 * MINUTE;
    const page = await openReview(reviewDueAt(deadline), { responders: [reply(200, { data: closedRecord({ version: 8 }), meta: meta() })] });
    await chooseClose();
    await typeInto(comment(), TEXT.notEscalatedComment);
    expect(isDisabled(closeButton())).toBe(false);
    // The clock passes the deadline with no timer firing: only the send-time run can see it.
    vi.setSystemTime(new Date(deadline + SECOND));
    const runs = closeRuns().length;

    await user.click(closeButton());
    await settle(20);

    expect(closeRuns().length, 'a run at send time').toBeGreaterThan(runs);
    expect(instantOf(closeRuns().at(-1)[3])).toBeGreaterThanOrEqual(deadline + SECOND);
    expect(page.fake.requestsTo('POST', CLOSE_PATH), 'nothing sent while the breach fields are empty').toHaveLength(0);
    expect(breachCategory()).not.toBeNull();
    expect(comment()).toHaveValue(TEXT.notEscalatedComment);

    await fillBreach();
    await user.click(closeButton());
    await settle(40);

    const sent = page.fake.requestsTo('POST', CLOSE_PATH);
    expect(sent).toHaveLength(1);
    expect(sent[0].body.breach).toEqual(expect.objectContaining({ breachCategoryId: CATEGORY.workload.id, explanation: EXPLANATION }));
    expect(sent[0].body.comment).toBe(TEXT.notEscalatedComment);
  });
});
