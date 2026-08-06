// App-level tests for the actionRequirements rechecks of the coaching and
// verification panels (build slice 6, sub-slice 6a, area A5): while
// src/evaluation/panels/CoachingPanel.jsx or
// src/evaluation/panels/VerificationPanel.jsx is open, the client runs SLA's
// actionRequirements(evaluation, action, actor, now, directory) for the
// panel's action with the signed-in user, server time and the bootstrap user
// directory; re-runs it every 30 seconds, on window focus and at the open
// attempt's deadlineIso; shows the breach fields and the now-overdue notice
// without a reload, keeping every entered value; flips the overdue comment
// rule of Accept and close together with them; and runs it once more at send
// time. The coaching panel runs it for submitCoaching only, never for
// saveCoachingDraft (decision G135, SLA-CLOCK-007). The breach fields,
// categories and sends are coaching-panel-breach.test.jsx and
// verification-panel-breach.test.jsx; the hook alone is
// useActionRequirements.test.jsx.
//
// Staged under tests/_pending/slice6/unit/evaluation/; the 6a pre-flight
// moves it unchanged to tests/unit/evaluation/ (G147), so the imports and
// vi.mock paths below are relative to that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md (Action
// Panels item 4: the inputs of the client run, the schedule, "This stage is
// now overdue. Breach documentation is required.", the send-time run; the
// Verification row: the Accept and close comment required, with at least 10
// characters, when the latest run reports `comment`: overdue), the SLA
// design (the client clock rules SLA-CLOCK-002 to 004, 009, 011) and
// decisions G134, G135 and G148 in docs/research/slice6/decisions-6.md (the
// Reopen and Delete draft dialogs and the scoring review step share these
// rules; every ID cited here is [x]).
//
// Module contract (G134, G139): both panels reuse
// useActionRequirements(evaluation, action) and BreachFields unchanged.
// SLA's actionRequirements is wrapped in a vi.fn spy; renderApp re-imports
// the App after vi.resetModules, so each test reads the spy the App uses
// through a dynamic import after the page opens.
//
// DOM contract: the coaching panel is the `data-shortcut-region` element
// holding the h2 "Coaching for {Care Navigator name}", with no action cards,
// the primary button "Submit coaching", the secondary "Save coaching draft"
// and the Textarea "Coaching notes"; the verification panel is the one
// holding the h2 "Verify coaching", with action cards named from
// ACTION_LABELS, the Textareas "Comment" and "Reason"; the breach fields are
// "Breach category" and "Explanation".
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
  closeEvaluationPage,
  DIRECTORY,
  EVAL_ID,
  openEvaluationPage,
  PEOPLE,
  storedAttempt,
  TEXT,
  withOperations,
} from '../../helpers/ui/evaluation-projections.js';
import { authMeFor, bootstrapWithDirectory, ulidId } from '../../helpers/ui/work-item-fixtures.js';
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

// Transform the App's module graph once before the first test, outside any test's time limit.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const T0 = Date.parse(START_ISO);
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const iso = (ms) => new Date(ms).toISOString();
const instantOf = (now) => (typeof now === 'number' ? now : Date.parse(now));

const SUBMIT = ACTION_LABELS.submitCoaching;
const SAVE = ACTION_LABELS.saveCoachingDraft;
const ACCEPT = ACTION_LABELS.acceptCoaching;
const RETURN = ACTION_LABELS.returnCoaching;
const SUBMIT_PATH = `/api/evaluations/${EVAL_ID}/actions/submitCoaching`;
const SAVE_PATH = `/api/evaluations/${EVAL_ID}/actions/saveCoachingDraft`;
const RETURN_PATH = `/api/evaluations/${EVAL_ID}/actions/returnCoaching`;
const NOW_OVERDUE = 'This stage is now overdue. Breach documentation is required.';
const EXPLANATION = 'Coaching sessions were paused for the team offsite.';
const EDITED_NOTES = 'Walked through the missed appointment question and the callback script.';
const RETURN_REASON = 'The coaching notes do not cover the missed appointment question.';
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

function coachingResponse(extra = {}) {
  return {
    id: ulidId('HIS', 41),
    attemptNumber: 1,
    status: 'draft',
    notes: TEXT.coachingNotes,
    correctiveAction: TEXT.coachingCorrective,
    expectedImprovement: null,
    coachingDeliveredDate: '2026-10-07',
    supportingNotes: null,
    careNavigatorResponse: null,
    savedAtIso: '2026-10-07T17:00:00.000Z',
    submittedAtIso: null,
    submittedByUserId: null,
    ...extra,
  };
}

function attemptDueAt(n, stageType, owner, deadlineMs) {
  return storedAttempt({
    n,
    stageType,
    owner,
    startedAtIso: iso(deadlineMs - 9 * HOUR),
    dueSoonAtIso: iso(deadlineMs - 30 * MINUTE),
    deadlineIso: iso(deadlineMs),
    followUpAtIso: iso(deadlineMs + 24 * HOUR),
  });
}

/** With Operations, a saved coaching draft holding every field submitCoaching needs; Ops Coaching due at `deadlineMs`. */
function coachingDueAt(deadlineMs, overrides = {}) {
  const coaching = attemptDueAt(3, 'ops_coaching', PEOPLE.ops_personnel, deadlineMs);
  const base = withOperations();
  return withOperations({
    coachingResponse: coachingResponse(),
    slaAttempts: [...base.slaAttempts.slice(0, -1), coaching],
    activeAttempt: activeAttemptOf(coaching),
    allowedActions: [entry('saveCoachingDraft'), entry('submitCoaching', { breach: deadlineMs < T0 })],
    ...overrides,
  });
}

/** Coaching delivered, the QA Lead's QA Lead Verification attempt due at `deadlineMs`. */
function verificationDueAt(deadlineMs, overrides = {}) {
  const coachingDone = storedAttempt({
    n: 3,
    stageType: 'ops_coaching',
    owner: PEOPLE.ops_personnel,
    startedAtIso: '2026-10-05T18:00:00.000Z',
    dueSoonAtIso: '2026-10-07T14:30:00.000Z',
    deadlineIso: '2026-10-07T19:00:00.000Z',
    followUpAtIso: '2026-10-08T19:00:00.000Z',
    closedAtIso: '2026-10-07T13:00:00.000Z',
  });
  const verification = attemptDueAt(4, 'qa_lead_verification', PEOPLE.qa_lead, deadlineMs);
  const overdue = deadlineMs < T0;
  const base = withOperations();
  return withOperations({
    status: 'coaching_delivered',
    coachingResponse: coachingResponse({ status: 'submitted', submittedAtIso: '2026-10-07T13:00:00.000Z', submittedByUserId: PEOPLE.ops_personnel.id }),
    slaAttempts: [...base.slaAttempts.slice(0, -1), coachingDone, verification],
    activeAttempt: activeAttemptOf(verification),
    allowedActions: [entry('acceptCoaching', { comment: overdue, breach: overdue }, overdue ? 10 : null), entry('returnCoaching', { reason: true, breach: overdue })],
    ...overrides,
  });
}

// ---------------------------------------------------------------------------
// Harness

let user;
let actionRequirements;
let panelOf;

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  closeEvaluationPage();
  cleanup();
  user = undefined;
  actionRequirements = undefined;
  panelOf = undefined;
});

function regionWithHeading(match) {
  const heading = [...document.querySelectorAll('h2')].find((h) => match(h.textContent.trim()));
  return heading?.closest('[data-shortcut-region]') ?? null;
}

const coachingPanel = () => regionWithHeading((t) => t.startsWith('Coaching for '));
const verificationPanel = () => regionWithHeading((t) => t === 'Verify coaching');

async function open(role, record, routes = {}) {
  const page = await openEvaluationPage({ role, records: [record] });
  for (const [path, responders] of Object.entries(routes)) page.fake.on('POST', path, ...responders);
  ({ actionRequirements } = await import('../../../src/domain/sla.js'));
  user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
  // Testing Library's async wrapper advances fake timers only through a `jest` global.
  vi.stubGlobal('jest', { advanceTimersByTime: (ms) => vi.advanceTimersByTime(ms) });
  panelOf = role === 'ops_personnel' ? coachingPanel : verificationPanel;
  expect(panelOf(), `the ${role === 'ops_personnel' ? 'coaching' : 'verification'} panel`).not.toBeNull();
  return page;
}

const openCoaching = (record, routes) => open('ops_personnel', record, routes);
const openVerification = (record, routes) => open('qa_lead', record, routes);

function isDisabled(element) {
  return Boolean(element?.disabled) || element?.getAttribute('aria-disabled') === 'true';
}

async function chooseAction(name) {
  const card = within(panelOf()).getByRole('radio', { name: new RegExp(`^${name}`) });
  if (card.getAttribute('aria-checked') !== 'true' && !card.checked) await user.click(card);
  await settle(20);
}

function button(name) {
  return within(panelOf()).getByRole('button', { name });
}

function breachCategory() {
  return within(panelOf()).queryByRole('combobox', { name: /Breach category/i });
}

function explanation() {
  return within(panelOf()).queryByLabelText(/^Explanation/i);
}

function field(label) {
  return within(panelOf()).getByLabelText(label);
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

/** The spy's calls for `action`, in order. */
function runsOf(action) {
  return actionRequirements.mock.calls.filter((call) => call[1] === action);
}

function meta() {
  return { storeEpoch: STORE_EPOCH, storeRev: 43 };
}

function expectDirectoryArgument(directory, role) {
  const users = bootstrapWithDirectory(authMeFor(role), DIRECTORY).data.users;
  expect(Array.isArray(directory), 'the directory projection, not undefined').toBe(true);
  for (const u of users) {
    expect(directory, u.id).toContainEqual(expect.objectContaining({ id: u.id, role: u.role, status: u.status, programCodes: u.programCodes }));
  }
}

// ---------------------------------------------------------------------------
// The coaching panel

describe('the coaching panel: the inputs of the client run', () => {
  // @spec UI-PAGE-PANEL-009, SLA-CLOCK-002, SLA-CLOCK-011
  it('runs actionRequirements for submitCoaching with the signed-in Operational Personnel user, server time and the bootstrap user directory', async () => {
    const page = await openCoaching(coachingDueAt(T0 + HOUR));
    expect(breachCategory(), 'within the deadline by the browser clock').toBeNull();

    // Server time runs two hours ahead of the browser clock: past the deadline.
    await page.emitHeartbeat(2 * HOUR);

    expect(breachCategory(), 'judged by server time, not the raw browser clock').not.toBeNull();
    const [evaluation, action, actor, now, directory] = runsOf('submitCoaching').at(-1);
    expect(evaluation.id).toBe(EVAL_ID);
    expect(action).toBe('submitCoaching');
    expect(actor).toEqual(expect.objectContaining({ id: PEOPLE.ops_personnel.id, role: 'ops_personnel' }));
    expect(instantOf(now)).toBeGreaterThanOrEqual(T0 + 2 * HOUR - SECOND);
    expect(instantOf(now)).toBeLessThan(T0 + 2 * HOUR + 10 * SECOND);
    expectDirectoryArgument(directory, 'ops_personnel');
  });

  // @spec UI-PAGE-PANEL-009
  it('never runs actionRequirements for saveCoachingDraft: not at open, not on the schedule, not on focus and not when the draft is saved', async () => {
    const saved = coachingDueAt(T0 + HOUR, { version: 8, coachingResponse: coachingResponse({ savedAtIso: START_ISO }) });
    const page = await openCoaching(coachingDueAt(T0 + HOUR), { [SAVE_PATH]: [reply(200, { data: saved, meta: meta() })] });
    await passTime(30 * SECOND);
    await focusWindow();
    await user.click(button(SAVE));
    await settle(40);

    expect(page.fake.requestsTo('POST', SAVE_PATH)).toHaveLength(1);
    expect(runsOf('submitCoaching').length, 'the panel runs it for Submit coaching').toBeGreaterThan(0);
    expect(runsOf('saveCoachingDraft'), 'never for the draft save').toEqual([]);
  });
});

describe('the coaching panel: re-runs while it is open', () => {
  // @spec UI-PAGE-PANEL-012, EVAL-ACTIONS-005, SLA-CLOCK-003
  it('shows the breach fields at the next 30-second run after the clock passes the deadline', async () => {
    const deadline = T0 + 10 * MINUTE;
    await openCoaching(coachingDueAt(deadline));
    vi.setSystemTime(new Date(deadline + SECOND));
    expect(breachCategory()).toBeNull();
    const runs = runsOf('submitCoaching').length;

    await passTime(30 * SECOND);

    expect(runsOf('submitCoaching').length, 'a scheduled run').toBeGreaterThan(runs);
    expect(breachCategory(), 'without a reload').not.toBeNull();
    expect(explanation()).not.toBeNull();
  });

  // @spec UI-PAGE-PANEL-013, EVAL-ACTIONS-005, SLA-CLOCK-003
  it('shows the breach fields when the window regains focus after the deadline', async () => {
    const deadline = T0 + 10 * MINUTE;
    await openCoaching(coachingDueAt(deadline));
    vi.setSystemTime(new Date(deadline + SECOND));
    expect(breachCategory()).toBeNull();

    await focusWindow();

    expect(breachCategory()).not.toBeNull();
  });

  // @spec UI-PAGE-PANEL-012, UI-PAGE-PANEL-014, SLA-CLOCK-004, EVAL-ACTIONS-005
  it("shows the breach fields and the notice at the attempt's deadline, before the next 30-second mark, keeping the edited coaching notes", async () => {
    const deadline = T0 + 20 * SECOND;
    const page = await openCoaching(coachingDueAt(deadline));
    await typeInto(field(/^Coaching notes/i), EDITED_NOTES);
    const reads = page.recordRequests().length;

    await passTime(20 * SECOND - 10);
    expect(breachCategory(), 'not before the deadline').toBeNull();
    await passTime(20);

    expect(breachCategory(), 'breach fields without a reload').not.toBeNull();
    expect(explanation()).not.toBeNull();
    expect(within(coachingPanel()).getByText(NOW_OVERDUE)).toBeInTheDocument();
    expect(field(/^Coaching notes/i)).toHaveValue(EDITED_NOTES);
    expect(field(/^Corrective action/i)).toHaveValue(TEXT.coachingCorrective);
    expect(page.recordRequests().length, 'no refetch').toBe(reads);
  });

  // @spec SLA-CLOCK-004
  it('shows no now-overdue notice when the Ops Coaching attempt was already overdue when the panel opened', async () => {
    await openCoaching(coachingDueAt(T0 - HOUR));

    expect(breachCategory()).not.toBeNull();
    expect(within(coachingPanel()).queryByText(NOW_OVERDUE)).toBeNull();
  });
});

describe('the coaching panel: the send-time run', () => {
  // @spec UI-PAGE-PANEL-038, SLA-CLOCK-009, EVAL-ACTIONS-005
  it('runs once more when Submit coaching is pressed: does not send while the newly required breach fields are empty, then sends breach', async () => {
    const deadline = T0 + 10 * MINUTE;
    const delivered = verificationDueAt(T0 + 9 * HOUR, { version: 8, allowedActions: [] });
    const page = await openCoaching(coachingDueAt(deadline), { [SUBMIT_PATH]: [reply(200, { data: delivered, meta: meta() })] });
    expect(isDisabled(button(SUBMIT)), 'the saved draft is complete').toBe(false);
    // The clock passes the deadline with no timer firing: only the send-time run can see it.
    vi.setSystemTime(new Date(deadline + SECOND));
    const runs = runsOf('submitCoaching').length;

    await user.click(button(SUBMIT));
    await settle(20);

    expect(runsOf('submitCoaching').length, 'a run at send time').toBeGreaterThan(runs);
    expect(instantOf(runsOf('submitCoaching').at(-1)[3])).toBeGreaterThanOrEqual(deadline + SECOND);
    expect(page.fake.requestsTo('POST', SUBMIT_PATH), 'nothing sent while the breach fields are empty').toHaveLength(0);
    expect(breachCategory()).not.toBeNull();
    expect(field(/^Coaching notes/i)).toHaveValue(TEXT.coachingNotes);

    await fillBreach();
    await user.click(button(SUBMIT));
    await settle(40);

    const sent = page.fake.requestsTo('POST', SUBMIT_PATH);
    expect(sent).toHaveLength(1);
    expect(sent[0].body.breach).toEqual(expect.objectContaining({ breachCategoryId: CATEGORY.workload.id, explanation: EXPLANATION }));
    expect(sent[0].body.notes).toBe(TEXT.coachingNotes);
  });
});

// ---------------------------------------------------------------------------
// The verification panel

describe('the verification panel: the inputs of the client run', () => {
  // @spec UI-PAGE-PANEL-009, SLA-CLOCK-002, SLA-CLOCK-011
  it('runs actionRequirements for the chosen verification action with the signed-in QA Lead, server time and the bootstrap user directory', async () => {
    const page = await openVerification(verificationDueAt(T0 + HOUR));
    await chooseAction(ACCEPT);
    expect(breachCategory(), 'within the deadline by the browser clock').toBeNull();

    await page.emitHeartbeat(2 * HOUR);

    expect(breachCategory(), 'judged by server time, not the raw browser clock').not.toBeNull();
    const [evaluation, action, actor, now, directory] = runsOf('acceptCoaching').at(-1);
    expect(evaluation.id).toBe(EVAL_ID);
    expect(action).toBe('acceptCoaching');
    expect(actor).toEqual(expect.objectContaining({ id: PEOPLE.qa_lead.id, role: 'qa_lead' }));
    expect(instantOf(now)).toBeGreaterThanOrEqual(T0 + 2 * HOUR - SECOND);
    expect(instantOf(now)).toBeLessThan(T0 + 2 * HOUR + 10 * SECOND);
    expectDirectoryArgument(directory, 'qa_lead');

    await chooseAction(RETURN);
    expect(runsOf('returnCoaching').length, 'the newly chosen action is run').toBeGreaterThan(0);
    expect(breachCategory(), 'Return to Operations closes the same overdue attempt').not.toBeNull();
  });
});

describe('the verification panel: re-runs while it is open', () => {
  // @spec UI-PAGE-PANEL-012, EVAL-ACTIONS-005, SLA-CLOCK-003
  it('shows the breach fields for Return to Operations at the next 30-second run after the clock passes the deadline', async () => {
    const deadline = T0 + 10 * MINUTE;
    await openVerification(verificationDueAt(deadline));
    await chooseAction(RETURN);
    vi.setSystemTime(new Date(deadline + SECOND));
    expect(breachCategory()).toBeNull();

    await passTime(30 * SECOND);

    expect(breachCategory(), 'without a reload').not.toBeNull();
  });

  // @spec UI-PAGE-PANEL-013, EVAL-ACTIONS-005, SLA-CLOCK-003
  it('shows the breach fields for Return to Operations when the window regains focus after the deadline', async () => {
    const deadline = T0 + 10 * MINUTE;
    await openVerification(verificationDueAt(deadline));
    await chooseAction(RETURN);
    vi.setSystemTime(new Date(deadline + SECOND));
    expect(breachCategory()).toBeNull();

    await focusWindow();

    expect(breachCategory()).not.toBeNull();
  });

  // @spec UI-PAGE-PANEL-014, SLA-CLOCK-003, SLA-CLOCK-004, EVAL-ACTIONS-005
  it('flips the overdue comment rule of Accept and close together with the breach fields and the notice at the deadline, keeping the typed comment', async () => {
    const deadline = T0 + 20 * SECOND;
    await openVerification(verificationDueAt(deadline));
    await chooseAction(ACCEPT);
    await typeInto(field(/^Comment/i), SHORT_COMMENT);
    expect(isDisabled(button(ACCEPT)), 'within its deadline Accept and close takes a short comment').toBe(false);
    expect(within(verificationPanel()).queryByText(/at least 10 characters/i)).toBeNull();

    await passTime(20 * SECOND + 10);

    expect(breachCategory(), 'the breach fields appear').not.toBeNull();
    expect(within(verificationPanel()).getByText(NOW_OVERDUE)).toBeInTheDocument();
    expect(field(/^Comment/i), 'the typed comment is kept').toHaveValue(SHORT_COMMENT);
    await fillBreach();
    expect(isDisabled(button(ACCEPT)), 'the overdue comment now needs 10 characters').toBe(true);
    expect(within(verificationPanel()).getAllByText(/at least 10 characters/i).length).toBeGreaterThan(0);

    await typeInto(field(/^Comment/i), TEXT.closureComment);
    expect(isDisabled(button(ACCEPT))).toBe(false);
  });

  // @spec SLA-CLOCK-004
  it('shows no now-overdue notice when the QA Lead Verification attempt was already overdue when the panel opened', async () => {
    await openVerification(verificationDueAt(T0 - HOUR));
    await chooseAction(ACCEPT);

    expect(breachCategory()).not.toBeNull();
    expect(within(verificationPanel()).queryByText(NOW_OVERDUE)).toBeNull();
  });
});

describe('the verification panel: the send-time run', () => {
  // @spec UI-PAGE-PANEL-038, SLA-CLOCK-009, EVAL-ACTIONS-005
  it('runs once more when Return to Operations is pressed: does not send while the newly required breach fields are empty, then sends breach', async () => {
    const deadline = T0 + 10 * MINUTE;
    const returned = withOperations({ version: 8, coachingResponse: coachingResponse({ id: ulidId('HIS', 42), attemptNumber: 2, savedAtIso: null }) });
    const page = await openVerification(verificationDueAt(deadline), { [RETURN_PATH]: [reply(200, { data: returned, meta: meta() })] });
    await chooseAction(RETURN);
    await typeInto(field(/^Reason/i), RETURN_REASON);
    expect(isDisabled(button(RETURN))).toBe(false);
    vi.setSystemTime(new Date(deadline + SECOND));
    const runs = runsOf('returnCoaching').length;

    await user.click(button(RETURN));
    await settle(20);

    expect(runsOf('returnCoaching').length, 'a run at send time').toBeGreaterThan(runs);
    expect(instantOf(runsOf('returnCoaching').at(-1)[3])).toBeGreaterThanOrEqual(deadline + SECOND);
    expect(page.fake.requestsTo('POST', RETURN_PATH), 'nothing sent while the breach fields are empty').toHaveLength(0);
    expect(breachCategory()).not.toBeNull();
    expect(field(/^Reason/i)).toHaveValue(RETURN_REASON);

    await fillBreach();
    await user.click(button(RETURN));
    await settle(40);

    const sent = page.fake.requestsTo('POST', RETURN_PATH);
    expect(sent).toHaveLength(1);
    expect(sent[0].body.breach).toEqual(expect.objectContaining({ breachCategoryId: CATEGORY.workload.id, explanation: EXPLANATION }));
    expect(sent[0].body.reason).toBe(RETURN_REASON);
  });
});
