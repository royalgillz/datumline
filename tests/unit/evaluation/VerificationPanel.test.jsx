// App-level tests for the verification panel's summary and inputs (build
// slice 6, sub-slice 6a, area A4): src/evaluation/panels/VerificationPanel.jsx
// on the evaluation page in `verify` mode, rendered through the shared
// ActionPanel. The panel shows a definition-list summary of the submitted
// coaching and of the earlier coaching attempts with their return reasons;
// Accept and close takes a comment that is required with at least the
// reported `minLength` (10 after trimming) whenever the latest client run of
// `actionRequirements` reports `comment` (the open QA Lead Verification
// attempt is overdue), not only when the read-time `requires` did; Return to
// Operations takes a reason (the server's minimum of 10 characters,
// EVAL-COACH-012, applied through the returnCoaching request schema).
//
// Staged under tests/_pending/slice6/unit/evaluation/ (decision G147,
// docs/research/slice6/decisions-6.md); the 6a pre-flight moves it unchanged
// to tests/unit/evaluation/, so the imports and vi.mock paths below are
// relative to that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md (Page
// Modes: `verify` yields the Verification panel; Action Panels items 1 to 4
// and 7, the Verification row of the panel table), the evaluation-workflow
// design (`acceptCoaching` overdue comment rule, EVAL-COACH-017;
// `returnCoaching` reason rule, EVAL-COACH-012), the SLA design
// (`actionRequirements`: `comment` with `minLength` 10 for acceptCoaching past
// the deadline) and decisions G139 and G148 in
// docs/research/slice6/decisions-6.md.
//
// DOM contract (the heading is the design's "Verify coaching", item 1; the
// rest follows the review panel's tests): the panel is the
// `data-shortcut-region` element holding the h2 "Verify coaching"; action
// cards are radios named from ACTION_LABELS ("Accept and close", "Return to
// Operations"); the inputs are labelled "Comment" and "Reason"; the primary
// button is named for the chosen action; the breach fields are "Breach
// category" and "Explanation". Contract choices where no design fixes the
// detail: the summary is a `dl` inside the panel whose terms name the
// coaching fields as the coaching panel labels them ("Coaching notes",
// "Corrective action", "Care Navigator response"), and each earlier attempt's
// return reason is a definition (`dd`) of that list.
//
// Fake timers at START_ISO (Thursday 2026-10-08 12:00 EDT); the open QA Lead
// Verification attempt is due at 18:00 EDT unless a test moves its deadline.
// The client directory is the bootstrap's users plus the fixtures' DIRECTORY.
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is fictional.

import { act, cleanup, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { ACTION_LABELS } from '../../../src/ui/labels.js';
import { advance, reply, START_ISO, STORE_EPOCH } from '../../helpers/server/boot-fake-api.js';
import { settle } from '../../helpers/server/signin-app-harness.js';
import {
  activeAttemptOf,
  closeEvaluationPage,
  EVAL_ID,
  openEvaluationPage,
  PEOPLE,
  storedAttempt,
  TEXT,
  withOperations,
} from '../../helpers/ui/evaluation-projections.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';

// The bootstrap carries the program's breach categories, so an overdue attempt's breach fields can be completed.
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

const ACCEPT = ACTION_LABELS.acceptCoaching;
const RETURN = ACTION_LABELS.returnCoaching;
const ACCEPT_PATH = `/api/evaluations/${EVAL_ID}/actions/acceptCoaching`;
const RETURN_PATH = `/api/evaluations/${EVAL_ID}/actions/returnCoaching`;
const NINE_CHARS = '  Too short  ';
const TEN_CHARS = 'Minor gaps';
const ACCEPT_COMMENT = 'Coaching covers the instructions in full.';
const RETURN_REASON = 'Add the corrective action the instructions asked for.';
const EXPLANATION = 'Queue volume exceeded capacity for the day.';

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

/** A closed attempt on `dayIso`, started at 09:00 EDT and closed at 13:00 EDT. */
function closedOn(n, stageType, owner, dayIso, extra = {}) {
  return {
    ...storedAttempt({
      n,
      stageType,
      owner,
      startedAtIso: `${dayIso}T13:00:00.000Z`,
      dueSoonAtIso: `${dayIso}T17:30:00.000Z`,
      deadlineIso: `${dayIso}T22:00:00.000Z`,
      followUpAtIso: `${dayIso}T23:00:00.000Z`,
      closedAtIso: `${dayIso}T17:00:00.000Z`,
    }),
    ...extra,
  };
}

/** A submitted coaching response in EVAL's stored shape. */
function coachingAttempt(attemptNumber, notes, submittedAtIso, extra = {}) {
  return {
    id: `HIS-01JA4M3Z8K${String(40 + attemptNumber).padStart(16, '0')}`,
    attemptNumber,
    status: 'submitted',
    notes,
    correctiveAction: TEXT.coachingCorrective,
    expectedImprovement: null,
    coachingDeliveredDate: submittedAtIso.slice(0, 10),
    supportingNotes: null,
    careNavigatorResponse: { kind: 'acknowledged', comment: TEXT.careNavigatorResponse },
    savedAtIso: submittedAtIso,
    submittedAtIso,
    submittedByUserId: PEOPLE.ops_personnel.id,
    ...extra,
  };
}

/**
 * A coaching_delivered record read by the QA Lead at version 7: the open QA Lead Verification attempt (pool) is
 * due at `deadlineMs`. With `returned` the coaching was returned once (attempt 1 in coachingHistory with its
 * reason) and attempt 2 is the submitted response; otherwise attempt 1 is the submitted response.
 * `commentRequired` and `breach` are the read-time `requires` of acceptCoaching (and breach of returnCoaching).
 */
function deliveredRecord({ deadlineMs = T0 + 6 * HOUR, returned = true, commentRequired, breach } = {}) {
  const overdue = deadlineMs < T0;
  const comment = commentRequired ?? overdue;
  const needsBreach = breach ?? overdue;
  const base = withOperations();
  const verification = storedAttempt({
    n: 6,
    stageType: 'qa_lead_verification',
    owner: null,
    startedAtIso: iso(deadlineMs - 9 * HOUR),
    dueSoonAtIso: iso(deadlineMs - 30 * MINUTE),
    deadlineIso: iso(deadlineMs),
    followUpAtIso: iso(deadlineMs + 24 * HOUR),
  });
  const earlier = returned
    ? [
        closedOn(3, 'ops_coaching', PEOPLE.ops_personnel, '2026-10-05'),
        closedOn(4, 'qa_lead_verification', null, '2026-10-06', { closureReason: 'coaching_returned' }),
      ]
    : [];
  return withOperations({
    status: 'coaching_delivered',
    slaAttempts: [...base.slaAttempts.slice(0, 2), ...earlier, closedOn(5, 'ops_coaching', PEOPLE.ops_personnel, '2026-10-07'), verification],
    activeAttempt: activeAttemptOf(verification),
    coachingResponse: returned
      ? coachingAttempt(2, TEXT.coachingNotes, '2026-10-07T17:00:00.000Z')
      : coachingAttempt(1, TEXT.coachingNotes, '2026-10-07T17:00:00.000Z'),
    coachingHistory: returned
      ? [
          {
            ...coachingAttempt(1, TEXT.priorCoachingNotes, '2026-10-05T17:00:00.000Z'),
            endedKind: 'returned_to_operations',
            endedReason: TEXT.priorCoachingReturnReason,
            endedByUserId: PEOPLE.qa_lead.id,
            endedAtIso: '2026-10-06T17:00:00.000Z',
          },
        ]
      : [],
    allowedActions: [
      entry('acceptCoaching', { comment, breach: needsBreach }, comment ? 10 : null),
      entry('returnCoaching', { reason: true, breach: needsBreach }),
    ],
  });
}

/** The record after a committed decision, as the QA Lead reads it (no further action for them). */
function decided(record, status) {
  return reply(200, { data: { ...record, version: 8, status, allowedActions: [], activeAttempt: null }, meta: { storeEpoch: STORE_EPOCH, storeRev: 43 } });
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

async function open(record, { post = {} } = {}) {
  const page = await openEvaluationPage({ role: 'qa_lead', records: [record] });
  for (const [path, responder] of Object.entries(post)) page.fake.on('POST', path, responder);
  user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
  // Testing Library's async wrapper advances fake timers only through a `jest` global (as openScoringForm installs it).
  vi.stubGlobal('jest', { advanceTimersByTime: (ms) => vi.advanceTimersByTime(ms) });
  expect(verificationPanel(), 'the verification panel').not.toBeNull();
  return page;
}

function verificationPanel() {
  const heading = [...document.querySelectorAll('h2')].find((h) => h.textContent.trim() === 'Verify coaching');
  return heading?.closest('[data-shortcut-region]') ?? null;
}

function isDisabled(element) {
  return Boolean(element?.disabled) || element?.getAttribute('aria-disabled') === 'true';
}

async function choose(label) {
  await user.click(within(verificationPanel()).getByRole('radio', { name: new RegExp(`^${label}`) }));
  await settle(20);
}

function primaryButton(label) {
  return within(verificationPanel()).getByRole('button', { name: label });
}

function comment() {
  return within(verificationPanel()).getByRole('textbox', { name: /^Comment/i });
}

function reason() {
  return within(verificationPanel()).getByRole('textbox', { name: /^Reason/i });
}

function breachCategory() {
  return within(verificationPanel()).queryByRole('combobox', { name: /Breach category/i });
}

async function typeInto(control, text) {
  await user.clear(control);
  if (text) await user.type(control, text);
  await settle(10);
}

async function fillBreach() {
  await user.click(breachCategory());
  await settle(10);
  await user.click(within(document.body).getByRole('option', { name: 'Workload' }));
  await settle(20);
  await typeInto(within(verificationPanel()).getByLabelText(/^Explanation/i), EXPLANATION);
}

async function passTime(ms) {
  await act(async () => {
    await advance(ms);
  });
  await settle(20);
}

const squashText = (node) => node.textContent.replace(/\s+/g, ' ').trim();

// ---------------------------------------------------------------------------

describe('the summary of the submitted coaching and earlier attempts', () => {
  // @spec UI-PAGE-PANEL-031
  it('lists the submitted coaching and each earlier attempt with its return reason in a definition list, before any action is chosen', async () => {
    await open(deliveredRecord({ returned: true }));
    const panel = verificationPanel();
    const lists = [...panel.querySelectorAll('dl')];
    expect(lists.length, 'a definition-list summary').toBeGreaterThan(0);

    const terms = lists.flatMap((dl) => [...dl.querySelectorAll('dt')].map(squashText));
    const definitions = lists.flatMap((dl) => [...dl.querySelectorAll('dd')].map(squashText));
    for (const term of [/Coaching notes/i, /Corrective action/i, /Care Navigator response/i]) {
      expect(terms.some((t) => term.test(t)), String(term)).toBe(true);
    }

    // The submitted coaching (attempt 2).
    expect(definitions.some((d) => d.includes(TEXT.coachingNotes)), 'the submitted coaching notes').toBe(true);
    expect(definitions.some((d) => d.includes(TEXT.coachingCorrective)), 'the corrective action').toBe(true);
    expect(definitions.some((d) => d.includes(TEXT.careNavigatorResponse)), 'the Care Navigator response comment').toBe(true);

    // The earlier attempt (attempt 1) with the QA Lead's return reason.
    expect(definitions.some((d) => d.includes(TEXT.priorCoachingNotes)), 'the earlier attempt').toBe(true);
    expect(definitions.some((d) => d.includes(TEXT.priorCoachingReturnReason)), 'its return reason').toBe(true);

    // Nothing is chosen yet, and the summary is already there.
    expect(within(panel).getAllByRole('radio').every((radio) => radio.getAttribute('aria-checked') !== 'true' && !radio.checked)).toBe(true);
  });

  // @spec UI-PAGE-PANEL-031
  it('shows only the submitted coaching on a first attempt, with no earlier attempt or return reason', async () => {
    await open(deliveredRecord({ returned: false }));
    const text = [...verificationPanel().querySelectorAll('dl')].map(squashText).join(' ');
    expect(text).toContain(TEXT.coachingNotes);
    expect(text).not.toContain(TEXT.priorCoachingNotes);
    expect(text).not.toContain(TEXT.priorCoachingReturnReason);
  });
});

describe('Accept and close', () => {
  // @spec UI-PAGE-PANEL-032
  it('offers an optional comment Textarea while the verification stage is within its deadline, and sends it', async () => {
    const record = deliveredRecord();
    const page = await open(record, { post: { [ACCEPT_PATH]: decided(record, 'closed') } });
    await choose(ACCEPT);
    expect(comment().tagName).toBe('TEXTAREA');
    expect(breachCategory(), 'no breach fields within the deadline').toBeNull();
    expect(isDisabled(primaryButton(ACCEPT)), 'an empty comment is allowed').toBe(false);
    expect(within(verificationPanel()).queryByText(/at least 10 characters/i)).toBeNull();

    await typeInto(comment(), ACCEPT_COMMENT);
    await user.click(primaryButton(ACCEPT));
    await settle(40);

    const sent = page.fake.requestsTo('POST', ACCEPT_PATH);
    expect(sent).toHaveLength(1);
    expect(sent[0].body).toMatchObject({ baseVersion: 7, comment: ACCEPT_COMMENT });
  });

  // @spec UI-PAGE-PANEL-032
  it('requires a comment of at least 10 characters after trimming when the stage is overdue', async () => {
    await open(deliveredRecord({ deadlineMs: T0 - HOUR }));
    await choose(ACCEPT);
    expect(breachCategory(), 'the overdue stage needs breach documentation').not.toBeNull();
    await fillBreach();

    expect(isDisabled(primaryButton(ACCEPT)), 'empty comment').toBe(true);
    expect(within(verificationPanel()).getAllByText(/at least 10 characters/i).length).toBeGreaterThan(0);

    await typeInto(comment(), NINE_CHARS);
    expect(isDisabled(primaryButton(ACCEPT)), 'nine characters after trimming').toBe(true);

    await typeInto(comment(), TEN_CHARS);
    expect(isDisabled(primaryButton(ACCEPT)), 'ten characters').toBe(false);
  });

  // @spec UI-PAGE-PANEL-032
  it('requires the comment once the latest client run reports it, although the read-time requires did not', async () => {
    const deadline = T0 + 20 * SECOND;
    await open(deliveredRecord({ deadlineMs: deadline, commentRequired: false, breach: false }));
    await choose(ACCEPT);
    await typeInto(comment(), NINE_CHARS);
    expect(isDisabled(primaryButton(ACCEPT)), 'within the deadline a short comment is allowed').toBe(false);

    await passTime(20 * SECOND + 10);

    expect(breachCategory(), 'the breach fields appear at the deadline').not.toBeNull();
    await fillBreach();
    expect(isDisabled(primaryButton(ACCEPT)), 'the overdue comment now needs 10 characters after trimming').toBe(true);
    expect(within(verificationPanel()).getAllByText(/at least 10 characters/i).length).toBeGreaterThan(0);
    expect(comment(), 'the typed comment is kept').toHaveValue(NINE_CHARS);

    await typeInto(comment(), ACCEPT_COMMENT);
    expect(isDisabled(primaryButton(ACCEPT))).toBe(false);
  });
});

describe('Return to Operations', () => {
  // @spec UI-PAGE-PANEL-033
  it('offers a reason Textarea, enabled at 10 characters after trimming, and sends the reason', async () => {
    const record = deliveredRecord();
    const page = await open(record, { post: { [RETURN_PATH]: decided(record, 'assigned_ops') } });
    await choose(RETURN);
    expect(reason().tagName).toBe('TEXTAREA');
    expect(isDisabled(primaryButton(RETURN)), 'empty reason').toBe(true);

    await typeInto(reason(), NINE_CHARS);
    expect(isDisabled(primaryButton(RETURN)), 'nine characters after trimming').toBe(true);

    await typeInto(reason(), RETURN_REASON);
    expect(isDisabled(primaryButton(RETURN))).toBe(false);
    await user.click(primaryButton(RETURN));
    await settle(40);

    const sent = page.fake.requestsTo('POST', RETURN_PATH);
    expect(sent).toHaveLength(1);
    expect(sent[0].body).toMatchObject({ baseVersion: 7, reason: RETURN_REASON });
  });

  // @spec UI-PAGE-PANEL-033
  it('does not show the Accept and close comment while Return to Operations is chosen', async () => {
    await open(deliveredRecord());
    await choose(RETURN);
    expect(within(verificationPanel()).queryByRole('textbox', { name: /^Comment/i })).toBeNull();
    expect(reason()).not.toBeNull();
  });
});
