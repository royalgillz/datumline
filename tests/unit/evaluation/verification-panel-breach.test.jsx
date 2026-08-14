// App-level tests for the breach documentation half of the verification
// panel (build slice 6, sub-slice 6a, area A5): the breach fields on
// src/evaluation/panels/VerificationPanel.jsx (through the shared
// src/evaluation/ActionPanel.jsx) for Accept and close and Return to
// Operations on a coaching_delivered evaluation whose QA Lead Verification
// attempt is overdue; the categories offered; the other-reason field; the
// need shown inside the panel, not as a page banner; the primary button and
// the unmet list; the sends carrying `breach`; and a 2xx whose server result
// says no breach was needed. The rechecks of actionRequirements while the
// panel is open are coaching-requirements.test.jsx; the coaching panel half
// is coaching-panel-breach.test.jsx.
//
// Staged under tests/_pending/slice6/unit/evaluation/; the 6a pre-flight
// moves it unchanged to tests/unit/evaluation/ (G147), so the imports and
// vi.mock paths below are relative to that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md (Action
// Panels items 4 and 7, the Verification row: Accept and close needs a
// comment of at least 10 characters when the latest run reports `comment`,
// which is overdue; Banners: an action panel's breach need shows inside the
// panel), the SLA design (Breach Documentation; Breach categories: active
// ones in `order`), the data-platform design (a domain computation run in
// both places: the server result is authoritative and stored, the browser
// result a preview) and decisions G139 and G148 in
// docs/research/slice6/decisions-6.md.
//
// Module contract (G139): VerificationPanel({ evaluation, action, host,
// onDone, onResult, ...hostProps }) renders ActionPanel, which reuses
// BreachFields and useActionRequirements unchanged; one intent per send to
// `POST /api/evaluations/:id/actions/<action>` with `{ baseVersion,
// ...inputs, breach? }`.
//
// DOM contract (with the 6a A2 and A4 tests):
//   - the verification panel is the element marked `data-shortcut-region`
//     holding the h2 "Verify coaching";
//   - a RadioGroup of action cards whose accessible names start with
//     "Accept and close" and "Return to Operations" (ACTION_LABELS);
//   - the Accept and close comment is a Textarea labelled "Comment", the
//     Return to Operations reason a Textarea labelled "Reason";
//   - the primary button is named for the action, disabled (disabled or
//     aria-disabled) while the inputs are incomplete;
//   - the breach fields are the combobox "Breach category", the Textarea
//     "Explanation" and, for a category of kind `other`, "Other reason";
//   - the unmet list is `[data-slot="unmet-requirements"]`.
//
// The record is a coaching_delivered evaluation built on
// tests/helpers/ui/evaluation-projections.js `withOperations`, read by the
// QA Lead who owns its QA Lead Verification attempt. Fake timers at
// START_ISO (Thursday 2026-10-08 12:00 EDT). The bootstrap's breach
// categories are HAVEN's three active ones plus an inactive HAVEN category
// and a NOVA category, out of order.
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is fictional.

import { cleanup, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { ACTION_LABELS } from '../../../src/ui/labels.js';
import { reply, START_ISO, STORE_EPOCH } from '../../helpers/server/boot-fake-api.js';
import { CATEGORY, SHORT_EXPLANATION_MESSAGE } from '../../helpers/server/sla-close-fixtures.js';
import { settle } from '../../helpers/server/signin-app-harness.js';
import {
  activeAttemptOf,
  closedRecord,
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

const ACCEPT = ACTION_LABELS.acceptCoaching;
const RETURN = ACTION_LABELS.returnCoaching;
const ACCEPT_PATH = `/api/evaluations/${EVAL_ID}/actions/acceptCoaching`;
const RETURN_PATH = `/api/evaluations/${EVAL_ID}/actions/returnCoaching`;
const NOW_OVERDUE = 'This stage is now overdue. Breach documentation is required.';
const BOOT_ORDER = ['Workload', 'Awaiting information', 'Other'];
const EXPLANATION = 'Verification queue was short-staffed this week.';
const OTHER_REASON = 'The coaching call recording arrived a day late.';
const RETURN_REASON = 'The coaching notes do not cover the missed appointment question.';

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

/** The submitted coaching response the verification panel summarizes. */
function submittedCoaching() {
  return {
    id: ulidId('HIS', 41),
    attemptNumber: 1,
    status: 'submitted',
    notes: TEXT.coachingNotes,
    correctiveAction: TEXT.coachingCorrective,
    expectedImprovement: null,
    coachingDeliveredDate: '2026-10-06',
    supportingNotes: null,
    careNavigatorResponse: { kind: 'acknowledged', comment: TEXT.careNavigatorResponse },
    savedAtIso: '2026-10-07T13:00:00.000Z',
    submittedAtIso: '2026-10-07T13:00:00.000Z',
    submittedByUserId: PEOPLE.ops_personnel.id,
  };
}

/** The Ops Coaching attempt, completed on Oct 7 within its deadline. */
function coachingDone() {
  return storedAttempt({
    n: 3,
    stageType: 'ops_coaching',
    owner: PEOPLE.ops_personnel,
    startedAtIso: '2026-10-05T18:00:00.000Z',
    dueSoonAtIso: '2026-10-07T14:30:00.000Z',
    deadlineIso: '2026-10-07T19:00:00.000Z',
    followUpAtIso: '2026-10-08T19:00:00.000Z',
    closedAtIso: '2026-10-07T13:00:00.000Z',
  });
}

function verificationAttempt(deadlineMs, extra = {}) {
  return storedAttempt({
    n: 4,
    stageType: 'qa_lead_verification',
    owner: PEOPLE.qa_lead,
    startedAtIso: iso(deadlineMs - 9 * HOUR),
    dueSoonAtIso: iso(deadlineMs - 30 * MINUTE),
    deadlineIso: iso(deadlineMs),
    followUpAtIso: iso(deadlineMs + 24 * HOUR),
    ...extra,
  });
}

/** Coaching delivered, the QA Lead's QA Lead Verification attempt due at `deadlineMs` (default an hour ago). */
function verificationDueAt(deadlineMs = T0 - HOUR, overrides = {}) {
  const verification = verificationAttempt(deadlineMs);
  const overdue = deadlineMs < T0;
  const base = withOperations();
  return withOperations({
    status: 'coaching_delivered',
    coachingResponse: submittedCoaching(),
    slaAttempts: [...base.slaAttempts.slice(0, -1), coachingDone(), verification],
    activeAttempt: activeAttemptOf(verification),
    allowedActions: [entry('acceptCoaching', { comment: overdue, breach: overdue }, overdue ? 10 : null), entry('returnCoaching', { reason: true, breach: overdue })],
    ...overrides,
  });
}

/** The server's result of acceptCoaching: closed, the verification attempt completed compliant with breach null. */
function acceptedCompliant(deadlineMs = T0 - HOUR) {
  const base = withOperations();
  return closedRecord({
    kind: 'coaching_accepted',
    version: 8,
    coachingResponse: submittedCoaching(),
    opsAssigneeUserIds: [PEOPLE.ops_personnel.id],
    slaAttempts: [...base.slaAttempts.slice(0, -1), coachingDone(), verificationAttempt(deadlineMs, { closedAtIso: START_ISO, outcome: 'compliant' })],
  });
}

/** The server's result of returnCoaching as the QA Lead reads it: back with Operations. */
function returnedToOps() {
  return withOperations({ version: 8, coachingResponse: { ...submittedCoaching(), id: ulidId('HIS', 42), attemptNumber: 2, status: 'draft', savedAtIso: null, submittedAtIso: null, submittedByUserId: null } });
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

async function openVerification(record, { accept = [], ret = [] } = {}) {
  const page = await openEvaluationPage({ role: 'qa_lead', records: [record] });
  if (accept.length > 0) page.fake.on('POST', ACCEPT_PATH, ...accept);
  if (ret.length > 0) page.fake.on('POST', RETURN_PATH, ...ret);
  user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
  // Testing Library's async wrapper advances fake timers only through a `jest` global.
  vi.stubGlobal('jest', { advanceTimersByTime: (ms) => vi.advanceTimersByTime(ms) });
  expect(verificationPanel(), 'the verification panel').not.toBeNull();
  return page;
}

/** The verification panel: the shortcut region holding the h2 "Verify coaching". */
function verificationPanel() {
  const heading = [...document.querySelectorAll('h2')].find((h) => h.textContent.trim() === 'Verify coaching');
  return heading?.closest('[data-shortcut-region]') ?? null;
}

function isDisabled(element) {
  return Boolean(element?.disabled) || element?.getAttribute('aria-disabled') === 'true';
}

async function chooseAction(name) {
  const card = within(verificationPanel()).getByRole('radio', { name: new RegExp(`^${name}`) });
  if (card.getAttribute('aria-checked') !== 'true' && !card.checked) await user.click(card);
  await settle(20);
}

function primaryButton(name) {
  return within(verificationPanel()).getByRole('button', { name });
}

function breachCategory(root = verificationPanel()) {
  return within(root).queryByRole('combobox', { name: /Breach category/i });
}

function explanation(root = verificationPanel()) {
  return within(root).queryByLabelText(/^Explanation/i);
}

function otherReason(root = verificationPanel()) {
  return within(root).queryByLabelText(/^Other reason/i);
}

function comment() {
  return within(verificationPanel()).getByLabelText(/^Comment/i);
}

function reason() {
  return within(verificationPanel()).getByLabelText(/^Reason/i);
}

function unmetLines() {
  const list = verificationPanel().querySelector('[data-slot="unmet-requirements"]');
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

async function send(name) {
  await user.click(primaryButton(name));
  await settle(40);
}

function meta() {
  return { storeEpoch: STORE_EPOCH, storeRev: 43 };
}

// ---------------------------------------------------------------------------
// The fields

describe('the breach fields on the verification panel', () => {
  // @spec UI-PAGE-PANEL-009, EVAL-ACTIONS-006
  it('shows the category and explanation for Accept and close and for Return to Operations on the overdue QA Lead Verification attempt, with no now-overdue notice', async () => {
    await openVerification(verificationDueAt());

    for (const name of [ACCEPT, RETURN]) {
      await chooseAction(name);
      expect(breachCategory(), `${name}: breach category`).not.toBeNull();
      expect(explanation(), `${name}: explanation`).not.toBeNull();
      expect(within(verificationPanel()).queryByText(NOW_OVERDUE), `${name}: required at open, so no notice`).toBeNull();
    }
  });

  // @spec UI-PAGE-PANEL-009
  it('shows no breach fields while the QA Lead Verification attempt is within its deadline', async () => {
    await openVerification(verificationDueAt(T0 + HOUR));

    for (const name of [ACCEPT, RETURN]) {
      await chooseAction(name);
      expect(breachCategory(), name).toBeNull();
      expect(explanation(), name).toBeNull();
    }
  });

  // @spec UI-PAGE-PANEL-010, SLA-CATEGORY-010
  it("offers only the program's active breach categories, in order, for both verification actions", async () => {
    await openVerification(verificationDueAt());

    for (const name of [ACCEPT, RETURN]) {
      await chooseAction(name);
      expect(await optionLabels(breachCategory()), name).toEqual(BOOT_ORDER);
    }
  });

  // @spec UI-PAGE-PANEL-011
  it("shows the other-reason field only while the chosen category's kind is other", async () => {
    await openVerification(verificationDueAt());
    await chooseAction(RETURN);
    expect(otherReason(), 'no category chosen').toBeNull();

    await chooseCategory('Workload');
    expect(otherReason(), 'a standard category').toBeNull();

    await chooseCategory('Other');
    expect(otherReason(), 'the Other category').not.toBeNull();

    await chooseCategory('Awaiting information');
    expect(otherReason(), 'back to a standard category').toBeNull();
  });

  // @spec UI-PAGE-BANNER-010
  it('shows the breach need inside the verification panel and not as a page banner', async () => {
    await openVerification(verificationDueAt());
    await chooseAction(ACCEPT);
    const panel = verificationPanel();
    expect(breachCategory(panel)).not.toBeNull();

    const outside = pageBanners().filter((b) => !panel.contains(b) && /breach/i.test(b.textContent ?? ''));
    expect(outside.map((b) => b.textContent), 'no page banner about breach documentation').toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Sending

describe('sending a verification decision with breach documentation', () => {
  // @spec UI-PAGE-PANEL-018, UI-PAGE-PANEL-038, EVAL-ACTIONS-006, SLA-CLOCK-009
  it('holds Accept and close while the breach fields are empty, then sends breach with the overdue comment', async () => {
    const page = await openVerification(verificationDueAt(), { accept: [reply(200, { data: acceptedCompliant(), meta: meta() })] });
    await chooseAction(ACCEPT);
    await typeInto(comment(), TEXT.closureComment);
    expect(isDisabled(primaryButton(ACCEPT)), 'breach fields empty').toBe(true);

    await chooseCategory('Other');
    await typeInto(explanation(), EXPLANATION);
    expect(isDisabled(primaryButton(ACCEPT)), 'Other with no other reason').toBe(true);
    await typeInto(otherReason(), OTHER_REASON);
    expect(isDisabled(primaryButton(ACCEPT))).toBe(false);
    await send(ACCEPT);

    const requests = page.fake.requestsTo('POST', ACCEPT_PATH);
    expect(requests).toHaveLength(1);
    expect(requests[0].body).toEqual(
      expect.objectContaining({
        baseVersion: 7,
        comment: TEXT.closureComment,
        breach: expect.objectContaining({ breachCategoryId: CATEGORY.other.id, explanation: EXPLANATION, otherReason: OTHER_REASON }),
      }),
    );
  });

  // @spec UI-PAGE-PANEL-018, UI-PAGE-PANEL-038, EVAL-ACTIONS-006, SLA-CLOCK-009
  it('holds Return to Operations while the breach fields are empty, then sends breach with the reason', async () => {
    const page = await openVerification(verificationDueAt(), { ret: [reply(200, { data: returnedToOps(), meta: meta() })] });
    await chooseAction(RETURN);
    await typeInto(reason(), RETURN_REASON);
    expect(isDisabled(primaryButton(RETURN)), 'breach fields empty').toBe(true);

    await chooseCategory('Workload');
    await typeInto(explanation(), EXPLANATION);
    expect(isDisabled(primaryButton(RETURN))).toBe(false);
    await send(RETURN);

    const requests = page.fake.requestsTo('POST', RETURN_PATH);
    expect(requests).toHaveLength(1);
    expect(requests[0].body).toEqual(
      expect.objectContaining({
        baseVersion: 7,
        reason: RETURN_REASON,
        breach: expect.objectContaining({ breachCategoryId: CATEGORY.workload.id, explanation: EXPLANATION }),
      }),
    );
    expect(page.fake.requestsTo('POST', ACCEPT_PATH), 'one intent per send').toHaveLength(0);
  });

  // @spec UI-PAGE-PANEL-019
  it('lists each incomplete breach field beneath the disabled Accept and close button, then drops the list once they are complete', async () => {
    await openVerification(verificationDueAt());
    await chooseAction(ACCEPT);
    await typeInto(comment(), TEXT.closureComment);

    const button = primaryButton(ACCEPT);
    expect(isDisabled(button)).toBe(true);
    const list = verificationPanel().querySelector('[data-slot="unmet-requirements"]');
    expect(list, 'the unmet requirements list').not.toBeNull();
    expect(button.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING, 'the list follows the button').toBeTruthy();
    const lines = unmetLines();
    expect(lines.some((l) => l.startsWith('Breach category:')), lines.join(' | ')).toBe(true);
    expect(lines).toContain(`Explanation: ${SHORT_EXPLANATION_MESSAGE}`);
    expect(lines.some((l) => l.startsWith('Comment')), 'the valid comment is not listed').toBe(false);

    await chooseCategory('Workload');
    await typeInto(explanation(), EXPLANATION);
    expect(isDisabled(primaryButton(ACCEPT))).toBe(false);
    expect(unmetLines(), 'no list once ready').toBeNull();
  });

  // @spec UI-PAGE-PANEL-018, UI-PAGE-PANEL-019
  it('keeps Return to Operations disabled with complete breach fields while the returnCoaching schema fails on an empty reason, listing the reason', async () => {
    await openVerification(verificationDueAt());
    await chooseAction(RETURN);
    await chooseCategory('Workload');
    await typeInto(explanation(), EXPLANATION);

    expect(isDisabled(primaryButton(RETURN)), 'no reason yet').toBe(true);
    const lines = unmetLines();
    expect(lines, 'the unmet requirements list').not.toBeNull();
    expect(lines.some((l) => l.startsWith('Reason')), lines.join(' | ')).toBe(true);
    expect(lines.some((l) => /^(Breach category|Explanation):/.test(l)), 'the breach fields are complete').toBe(false);

    await typeInto(reason(), RETURN_REASON);
    expect(isDisabled(primaryButton(RETURN))).toBe(false);
  });

  // @spec DATA-DOMAIN-009
  it('takes the server result when it says no breach was needed: the record is replaced, the breach fields cleared and the attempt shown compliant', async () => {
    // The browser run judged the attempt overdue; the server closed it compliant with breach null.
    const closed = acceptedCompliant();
    expect(closed.slaAttempts.at(-1)).toEqual(expect.objectContaining({ stageType: 'qa_lead_verification', outcome: 'compliant', breach: null }));
    await openVerification(verificationDueAt(), { accept: [reply(200, { data: closed, meta: meta() })] });
    await chooseAction(ACCEPT);
    await typeInto(comment(), TEXT.closureComment);
    await chooseCategory('Workload');
    await typeInto(explanation(), EXPLANATION);

    await send(ACCEPT);

    expect(mainRegion().querySelector('[data-page-mode]')?.getAttribute('data-page-mode')).toBe('read');
    expect(screen.queryByRole('combobox', { name: /Breach category/i })).toBeNull();
    expect(screen.queryByLabelText(/^Explanation/i)).toBeNull();
    expect(document.body.textContent, 'the typed explanation is not kept anywhere').not.toContain(EXPLANATION);
    const sla = mainRegion().querySelector('#sla');
    expect(sla, 'the SLA attempts section').not.toBeNull();
    const verificationRow = [...sla.querySelectorAll('tbody tr')].find((row) => (row.textContent ?? '').includes('QA Lead Verification'));
    expect(verificationRow?.textContent, 'the stored outcome of the server result').toMatch(/Met: .* business/);
    expect(sla.textContent).not.toMatch(/Missed:/);
  });
});
