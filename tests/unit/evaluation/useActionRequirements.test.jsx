// Tests for the actionRequirements re-run on the stage-closing surfaces of
// slice 4 (build slice 4, sub-slice 4c, area C2): the hook
// src/evaluation/useActionRequirements.js on its own, then the two surfaces
// that use it in slice 4 (decision G85): the scoring form's pre-submission
// review step (`submit`) and the Delete draft dialog (`deleteDraft`). Only
// their slice-4 half closes here; the action panels and the Reopen dialog
// join in slices 5 to 7 and 10, so EVAL-ACTIONS-005 to 007, SLA-BREACH-017,
// SLA-CLOCK-002, 003, 004, 009, 011, SLA-CATEGORY-010, UI-PAGE-PANEL-012,
// 013, 014, 038 and UI-PAGE-ERR-013, 014 close with those surfaces: all are
// [x] except EVAL-ACTIONS-007, which stays [ ]. UI-PAGE-DIALOG-013
// names only the Delete draft dialog, so it closes here.
//
// Staged under tests/_pending/unit/evaluation/; the 4c pre-flight moves it
// unchanged to tests/unit/evaluation/, so the imports and vi.mock paths below
// are relative to that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md (Action
// Panels item 4: the client calls actionRequirements with the signed-in
// actor, `now` as browser time plus `liveStatus.serverOffsetMs` and the
// client data layer's user directory; re-runs every 30 seconds, on window
// focus and at the open attempt's `deadlineIso`; "This stage is now overdue.
// Breach documentation is required." when the fields appear on their own;
// at send time one more run, breach sent whenever it reports `breach`, the
// send held while newly required fields are empty; Dialogs from More
// actions: the Delete draft dialog re-runs on the same schedule; Results,
// Errors, and Conflicts: BREACH_DOCUMENTATION_REQUIRED), the scoring-form
// design (Pre-Submission Review: The deadline while the step is open), the
// SLA design (Breach Documentation; the client clock rules SLA-CLOCK-002 to
// 004, 009, 011) and decisions G85 and G86 in
// docs/research/slice4/decisions-4.md.
//
// Module contract under test (G86; the plan notes of 4c area C2):
//   useActionRequirements(evaluation, action, { destination } = {}) ->
//     { breach, comment, nextStageOwner, minLength, newlyRequired, recheck }
//   It calls SLA's actionRequirements(evaluation, action, actor, now,
//   directory) from src/domain/sla.js with the session user as `actor`,
//   `now` the server-corrected instant (useServerNow: browser time plus
//   snapshot.liveStatus.serverOffsetMs) and `directory` the bootstrap's
//   user directory projection (snapshot.bootstrap.users), at mount, every
//   30 seconds, on window focus and once the open attempt's `deadlineIso`
//   has passed (a run exactly at the deadline instant still reads compliant,
//   so the deadline run lands just after it, as useServerNow's does).
//   `newlyRequired` is true once `breach` turned from false to true while
//   mounted (false when it was already true at mount). `recheck()` runs it
//   once more at the current instant and returns the fresh
//   { breach, comment, nextStageOwner, minLength } (the send-time run).
//
// DOM contract of the surfaces (with BreachFields.test.jsx): the breach
// fields are a combobox "Breach category", a Textarea "Explanation" and,
// for kind `other`, "Other reason"; the review step's Overdue section is the
// section under a heading "Overdue"; the Possible duplicates section holds
// the acknowledgement reason Textarea; the submit button is "Submit for QA
// Lead review". The Delete draft dialog opens from the page header's "More
// actions" menu item "Delete draft" (ACTION_LABELS), is a dialog or
// alertdialog, offers "Reason" when the actor is not the assigned QAS and
// confirms with the button "Delete draft".
//
// Bootstrap breach categories: openScoringForm (tests/unit/helpers/
// scoring-fixtures.js) builds its bootstrap with bootstrapWithDirectory; this
// file wraps that helper with vi.mock so the bootstrap also carries the
// HAVEN categories of tests/helpers/server/sla-close-fixtures.js, out of
// order, as GET /api/bootstrap gives a QAS (active categories only).
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is fictional.

import { act, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { SessionProvider } from '../../../src/app/session.jsx';
import { capabilitiesFor } from '../../../src/domain/capabilities.js';
import { actionRequirements } from '../../../src/domain/sla.js';
import { useActionRequirements } from '../../../src/evaluation/useActionRequirements.js';
import { advance, BOOTSTRAP, reply } from '../../helpers/server/boot-fake-api.js';
import { validContent } from '../../helpers/server/eval-domain-fixtures.js';
import { BREACH_REQUIRED_MESSAGE, CATEGORY, SHORT_EXPLANATION_MESSAGE } from '../../helpers/server/sla-close-fixtures.js';
import { activeAttemptOf, DIRECTORY, EVAL_ID, PEOPLE, START_ISO, storedAttempt, submittedForReview, TEXT } from '../../helpers/ui/evaluation-projections.js';
import { authMeFor } from '../../helpers/ui/work-item-fixtures.js';
import { chooseOption, closeScoringForm, neverSubmittedDraft, openScoringForm, scorePanel, settle } from '../helpers/scoring-fixtures.js';

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit: renderApp
// re-imports the App after vi.resetModules, which then reuses the transformed modules.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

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
      body.data.breachCategories = [C.other, C.awaitingInformation, C.workload].map((c) => ({ ...c }));
      return body;
    },
  };
});

const NOW_OVERDUE = 'This stage is now overdue. Breach documentation is required.';
const T0 = Date.parse(START_ISO);
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const iso = (ms) => new Date(ms).toISOString();
const instantOf = (now) => (typeof now === 'number' ? now : Date.parse(now));

const QAS_ACTOR = authMeFor('qas').data.user;
const ACK_REASON = 'Same call scored twice by mistake; keeping this one.';
const EXPLANATION = 'Queue volume exceeded capacity for the day.';

/**
 * The assigned QAS's never-submitted draft whose open QAS Submission attempt is due at `deadlineMs`, every
 * rubric rated so Review and submit enters the step (scoring-form design, Pre-Submission Review, Entering
 * the step item 1; UI-SCORE-REVIEW-001, UI-SCORE-REVIEW-032).
 */
function draftDueAt(deadlineMs, overrides = {}) {
  const stored = storedAttempt({
    n: 1,
    stageType: 'qas_submission',
    owner: PEOPLE.qas,
    startedAtIso: iso(deadlineMs - 9 * HOUR),
    dueSoonAtIso: iso(deadlineMs - 30 * MINUTE),
    deadlineIso: iso(deadlineMs),
    followUpAtIso: iso(deadlineMs + 24 * HOUR),
  });
  return neverSubmittedDraft({ content: validContent(), slaAttempts: [stored], activeAttempt: activeAttemptOf(stored), ...overrides });
}

// ---------------------------------------------------------------------------
// The hook on its own

/** A boot double with the surface useShellBoot() and useServerNow() read. */
function fakeBoot({ serverOffsetMs = 0 } = {}) {
  const snapshot = Object.freeze({
    state: 'ready',
    user: QAS_ACTOR,
    bootstrap: { ...BOOTSTRAP.data, users: DIRECTORY.map((u) => ({ ...u, programCodes: [...u.programCodes] })) },
    liveStatus: Object.freeze({ state: 'live', lastConfirmedAtIso: START_ISO, storeRev: 42, stale: false, isLeader: true, serverOffsetMs }),
  });
  return { getSnapshot: () => snapshot, subscribe: () => () => {}, onLiveEvent: () => () => {}, intents: null, notifications: null };
}

function renderHookProbe(evaluation, { action = 'deleteDraft', serverOffsetMs = 0 } = {}) {
  const latest = { current: null };
  function Probe() {
    const result = useActionRequirements(evaluation, action);
    latest.current = result;
    return <output data-testid="probe" data-breach={String(result.breach)} data-newly={String(Boolean(result.newlyRequired))} />;
  }
  render(
    <SessionProvider user={QAS_ACTOR} capabilities={capabilitiesFor('qas')} boot={fakeBoot({ serverOffsetMs })} state="ready">
      <Probe />
    </SessionProvider>,
  );
  const probe = () => screen.getByTestId('probe');
  return {
    latest,
    breach: () => probe().getAttribute('data-breach') === 'true',
    newly: () => probe().getAttribute('data-newly') === 'true',
  };
}

function tick(ms) {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

describe('useActionRequirements', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(T0));
    actionRequirements.mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // @spec SLA-CLOCK-002, SLA-CLOCK-011, UI-PAGE-PANEL-012
  it("calls SLA's actionRequirements with the session actor, server time (browser time plus serverOffsetMs) and the bootstrap user directory", () => {
    const draft = draftDueAt(T0 + MINUTE);
    const { breach } = renderHookProbe(draft, { serverOffsetMs: 2 * MINUTE });

    expect(actionRequirements).toHaveBeenCalled();
    const [evaluation, action, actor, now, directory] = actionRequirements.mock.calls.at(-1);
    expect(evaluation).toEqual(draft);
    expect(action).toBe('deleteDraft');
    expect(actor).toEqual(expect.objectContaining({ id: QAS_ACTOR.id, role: 'qas' }));
    expect(instantOf(now), 'browser time plus the server offset').toBe(T0 + 2 * MINUTE);
    expect(directory).toEqual(DIRECTORY.map(({ id, name, role, status, programCodes }) => ({ id, name, role, status, programCodes })));
    expect(breach(), 'server time is past the deadline although the browser clock is not').toBe(true);
  });

  // @spec SLA-CLOCK-002
  it('judges the deadline by server time, not the raw browser clock', () => {
    const { breach } = renderHookProbe(draftDueAt(T0 + MINUTE), { serverOffsetMs: 0 });
    expect(breach()).toBe(false);
  });

  // @spec EVAL-ACTIONS-005, SLA-CLOCK-003, UI-PAGE-PANEL-012
  it('re-runs every 30 seconds while mounted', () => {
    const deadline = T0 + 10 * MINUTE;
    const { breach } = renderHookProbe(draftDueAt(deadline));
    tick(30 * SECOND);
    tick(30 * SECOND);
    expect(breach()).toBe(false);

    // The clock moves past the deadline without any timer firing.
    vi.setSystemTime(new Date(deadline + SECOND));
    tick(29 * SECOND);
    expect(breach(), 'no run before the next 30-second mark').toBe(false);
    tick(SECOND);
    expect(breach(), 'the 30-second run sees the passed deadline').toBe(true);
  });

  // @spec EVAL-ACTIONS-005, SLA-CLOCK-003, UI-PAGE-PANEL-013
  it('re-runs when the window regains focus', () => {
    const deadline = T0 + 10 * MINUTE;
    const { breach } = renderHookProbe(draftDueAt(deadline));
    vi.setSystemTime(new Date(deadline + SECOND));
    expect(breach()).toBe(false);

    act(() => {
      window.dispatchEvent(new FocusEvent('focus'));
    });
    expect(breach()).toBe(true);
  });

  // @spec EVAL-ACTIONS-005, SLA-CLOCK-003, UI-PAGE-PANEL-012
  it("re-runs at the open attempt's deadlineIso, before the next 30-second mark", () => {
    const { breach } = renderHookProbe(draftDueAt(T0 + 10 * SECOND));
    tick(10 * SECOND - 1);
    expect(breach()).toBe(false);
    tick(2);
    expect(breach()).toBe(true);
  });

  // @spec SLA-CLOCK-004, UI-PAGE-PANEL-014
  it('reports newlyRequired only when breach turns true while mounted', () => {
    const due = renderHookProbe(draftDueAt(T0 + 10 * SECOND));
    expect(due.newly()).toBe(false);
    tick(10 * SECOND + 1);
    expect(due.breach()).toBe(true);
    expect(due.newly(), 'the fields appeared on their own').toBe(true);
  });

  // @spec SLA-CLOCK-004
  it('does not report newlyRequired when breach was already required at mount', () => {
    const overdue = renderHookProbe(draftDueAt(T0 - HOUR));
    expect(overdue.breach()).toBe(true);
    expect(overdue.newly()).toBe(false);
  });

  // @spec SLA-CLOCK-009, UI-PAGE-PANEL-038
  it('recheck() runs once more at the current instant for the send-time check', () => {
    const deadline = T0 + 10 * MINUTE;
    const { latest, breach } = renderHookProbe(draftDueAt(deadline));
    vi.setSystemTime(new Date(deadline + SECOND));
    const calls = actionRequirements.mock.calls.length;

    let fresh = null;
    act(() => {
      fresh = latest.current.recheck();
    });
    expect(actionRequirements.mock.calls.length).toBeGreaterThan(calls);
    expect(instantOf(actionRequirements.mock.calls.at(-1)[3])).toBe(deadline + SECOND);
    expect(fresh).toEqual(expect.objectContaining({ breach: true }));
    expect(breach()).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// The surfaces: the review step and the Delete draft dialog

const BOOT_ORDER = ['Workload', 'Awaiting information', 'Other'];

function meta() {
  return { storeEpoch: '01JA4M3Z8KEPOCH00000000000', storeRev: 43 };
}

/** A submitPreview answer for `draft` with no blocking fields. */
function previewFor(draft, { breachRequirement = null, duplicateMatches = [] } = {}) {
  return (request) =>
    reply(200, {
      data: {
        evaluationId: request.body?.evaluationId ?? null,
        version: draft.version,
        header: {
          programCode: 'HAVEN',
          careNavigatorId: draft.content.careNavigatorId,
          careNavigatorNameSnapshot: draft.content.careNavigatorNameSnapshot,
          mrnMasked: '****7781',
          encounterTypeNameSnapshot: draft.content.encounterTypeNameSnapshot,
          encounterLocal: draft.content.encounterLocal,
          timezone: draft.content.timezone,
          sourceReference: null,
        },
        completion: { rated: 2, total: 3 },
        score: null,
        scoreClassification: null,
        effectiveSeverity: null,
        flags: [],
        fields: {},
        duplicateMatches,
        breachRequirement,
        attempt: { stageType: 'qas_submission', liveState: 'on_track', deadlineIso: draft.activeAttempt?.deadlineIso ?? null },
        configRevision: draft.draftConfigRevision,
        rework: null,
        canSubmit: true,
      },
      meta: meta(),
    });
}

const DUPLICATE = Object.freeze({ id: 'EV-1029', status: 'submitted', mrnMasked: '****7781', qasNameSnapshot: 'Test QAS', canOpen: true });

/** The section under the heading whose text is `name`, or null. */
function sectionNamed(name, root = document.body) {
  const heading = [...root.querySelectorAll('h1, h2, h3, h4')].find((h) => h.textContent.trim() === name);
  return heading ? (heading.closest('section') ?? heading.parentElement) : null;
}

function breachCategory(root) {
  return within(root).queryByRole('combobox', { name: /Breach category/i });
}

function explanation(root) {
  return within(root).queryByLabelText(/^Explanation/i);
}

async function optionLabels(user, control) {
  await user.click(control);
  await settle(5);
  const labels = screen.getAllByRole('option').map((o) => o.textContent.trim());
  await user.keyboard('{Escape}');
  await settle(5);
  return labels;
}

function submitButton() {
  return screen.getByRole('button', { name: 'Submit for QA Lead review' });
}

async function openReview(form) {
  await form.user.click(within(scorePanel()).getByRole('button', { name: /Review and submit/i }));
  await settle(40);
  expect(window.location.hash).toContain('step=review');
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

function dialogNamed(name) {
  return [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].find((d) => (d.textContent ?? '').includes(name)) ?? null;
}

async function openDeleteDraft(form) {
  const trigger = screen.getByRole('button', { name: /More actions/i });
  trigger.focus();
  await form.user.keyboard('{Enter}');
  await settle(10);
  await form.user.click(screen.getByRole('menuitem', { name: 'Delete draft' }));
  await settle(20);
  const dialog = dialogNamed('Delete draft');
  expect(dialog, 'the Delete draft dialog').not.toBeNull();
  return dialog;
}

function confirmDelete(dialog) {
  return within(dialog).getByRole('button', { name: /^Delete draft$/ });
}

describe('the review step re-runs actionRequirements for submit', () => {
  afterEach(() => {
    closeScoringForm();
  });

  // @spec EVAL-ACTIONS-005, EVAL-ACTIONS-006, SLA-CLOCK-003, SLA-CLOCK-004, SLA-CATEGORY-010
  it('shows the Overdue section with the now-overdue notice when the deadline passes while open, keeping the acknowledgement reason', async () => {
    const draft = draftDueAt(T0 + 20 * SECOND);
    const form = await openScoringForm({ hash: `#/evaluations/${draft.id}`, records: [draft], previewResponder: previewFor(draft, { duplicateMatches: [DUPLICATE] }) });
    await openReview(form);
    const duplicates = sectionNamed('Possible duplicates');
    await form.user.type(within(duplicates).getByRole('textbox'), ACK_REASON);
    expect(sectionNamed('Overdue')).toBeNull();

    await passTime(20 * SECOND + 1);

    const overdue = sectionNamed('Overdue');
    expect(overdue, 'the Overdue section without a reload').not.toBeNull();
    expect(within(overdue).getByText(NOW_OVERDUE)).toBeInTheDocument();
    expect(breachCategory(overdue)).not.toBeNull();
    expect(explanation(overdue)).not.toBeNull();
    expect(await optionLabels(form.user, breachCategory(overdue))).toEqual(BOOT_ORDER);
    expect(within(sectionNamed('Possible duplicates')).getByRole('textbox')).toHaveValue(ACK_REASON);
    expect(form.fake.requestsTo('POST', '/api/evaluations/queries/submitPreview'), 'a deadline passing does not re-run the preview').toHaveLength(1);
  });

  // @spec EVAL-ACTIONS-005, SLA-CLOCK-003
  it('shows the Overdue section when the window regains focus after the deadline', async () => {
    const deadline = T0 + 10 * MINUTE;
    const draft = draftDueAt(deadline);
    const form = await openScoringForm({ hash: `#/evaluations/${draft.id}`, records: [draft], previewResponder: previewFor(draft) });
    await openReview(form);
    vi.setSystemTime(new Date(deadline + SECOND));
    expect(sectionNamed('Overdue')).toBeNull();

    await focusWindow();

    expect(sectionNamed('Overdue')).not.toBeNull();
  });

  // @spec SLA-CLOCK-009, EVAL-ACTIONS-006, UI-SCORE-SUBMIT-003
  it('re-runs at send time: holds the submit while the newly required breach fields are empty, then sends breach', async () => {
    const deadline = T0 + 10 * MINUTE;
    const draft = draftDueAt(deadline);
    const form = await openScoringForm({
      hash: `#/evaluations/${draft.id}`,
      records: [draft],
      previewResponder: previewFor(draft),
      actionResponders: { submit: [reply(200, { data: submittedForReview({ version: draft.version + 1 }), meta: meta() })] },
    });
    await openReview(form);
    vi.setSystemTime(new Date(deadline + SECOND));

    await form.user.click(submitButton());
    await settle(20);
    expect(form.actions(EVAL_ID, 'submit'), 'nothing sent while the breach fields are empty').toHaveLength(0);
    const overdue = sectionNamed('Overdue');
    expect(overdue).not.toBeNull();

    await chooseOption(form.user, breachCategory(overdue), 'Workload');
    await form.user.type(explanation(overdue), EXPLANATION);
    await form.user.click(submitButton());
    await settle(40);

    const sent = form.actions(EVAL_ID, 'submit');
    expect(sent).toHaveLength(1);
    expect(sent[0].body.breach).toEqual(expect.objectContaining({ breachCategoryId: CATEGORY.workload.id, explanation: EXPLANATION }));
  });
});

describe('the Delete draft dialog re-runs actionRequirements for deleteDraft', () => {
  afterEach(() => {
    closeScoringForm();
  });

  // @spec UI-PAGE-DIALOG-013, EVAL-ACTIONS-006, SLA-CATEGORY-010
  it("shows the breach fields with the program's active categories in order when the draft is already overdue, without the now-overdue notice", async () => {
    const draft = draftDueAt(T0 - HOUR);
    const form = await openScoringForm({ hash: `#/evaluations/${draft.id}`, records: [draft] });

    const dialog = await openDeleteDraft(form);

    expect(breachCategory(dialog)).not.toBeNull();
    expect(explanation(dialog)).not.toBeNull();
    expect(within(dialog).queryByText(NOW_OVERDUE)).toBeNull();
    expect(await optionLabels(form.user, breachCategory(dialog))).toEqual(BOOT_ORDER);
  });

  // @spec UI-PAGE-DIALOG-013
  it('shows no breach fields while the draft is within its deadline', async () => {
    const draft = draftDueAt(T0 + HOUR);
    const form = await openScoringForm({ hash: `#/evaluations/${draft.id}`, records: [draft] });

    const dialog = await openDeleteDraft(form);

    expect(breachCategory(dialog)).toBeNull();
    expect(explanation(dialog)).toBeNull();
  });

  // @spec UI-PAGE-PANEL-012, UI-PAGE-PANEL-014, EVAL-ACTIONS-005, SLA-CLOCK-003, SLA-CLOCK-004
  it("shows the breach fields and the notice at the attempt's deadline, keeping the Administrator's typed reason", async () => {
    const draft = draftDueAt(T0 + 20 * SECOND, { allowedActions: ['deleteDraft'] });
    const form = await openScoringForm({ role: 'administrator', hash: `#/evaluations/${draft.id}`, records: [draft] });
    const dialog = await openDeleteDraft(form);
    const reason = within(dialog).getByLabelText(/^Reason/i);
    await form.user.type(reason, TEXT.deleteReason);
    expect(breachCategory(dialog)).toBeNull();

    await passTime(20 * SECOND + 1);

    const open = dialogNamed('Delete draft');
    expect(breachCategory(open), 'breach fields without a reload').not.toBeNull();
    expect(explanation(open)).not.toBeNull();
    expect(within(open).getByText(NOW_OVERDUE)).toBeInTheDocument();
    expect(within(open).getByLabelText(/^Reason/i)).toHaveValue(TEXT.deleteReason);
  });

  // @spec UI-PAGE-PANEL-012, SLA-CLOCK-003
  it('shows the breach fields at the next 30-second run after the clock passes the deadline', async () => {
    const deadline = T0 + 10 * MINUTE;
    const draft = draftDueAt(deadline);
    const form = await openScoringForm({ hash: `#/evaluations/${draft.id}`, records: [draft] });
    const dialog = await openDeleteDraft(form);
    vi.setSystemTime(new Date(deadline + SECOND));

    await passTime(30 * SECOND);

    expect(breachCategory(dialogNamed('Delete draft') ?? dialog)).not.toBeNull();
  });

  // @spec UI-PAGE-PANEL-013
  it('shows the breach fields when the window regains focus after the deadline', async () => {
    const deadline = T0 + 10 * MINUTE;
    const draft = draftDueAt(deadline);
    const form = await openScoringForm({ hash: `#/evaluations/${draft.id}`, records: [draft] });
    const dialog = await openDeleteDraft(form);
    vi.setSystemTime(new Date(deadline + SECOND));
    expect(breachCategory(dialog)).toBeNull();

    await focusWindow();

    expect(breachCategory(dialogNamed('Delete draft'))).not.toBeNull();
  });

  // @spec UI-PAGE-PANEL-038, SLA-CLOCK-009
  it('re-runs at send time: does not send while the newly required breach fields are empty, then sends breach', async () => {
    const deadline = T0 + 10 * MINUTE;
    const draft = draftDueAt(deadline);
    const deleted = { ...draft, version: draft.version + 1, deleted: { atIso: iso(deadline + 2 * SECOND), byUserId: PEOPLE.qas.id, reason: null }, activeAttempt: null, allowedActions: ['restoreDraft'] };
    const form = await openScoringForm({
      hash: `#/evaluations/${draft.id}`,
      records: [draft],
      actionResponders: { deleteDraft: [reply(200, { data: deleted, meta: meta() })] },
    });
    const dialog = await openDeleteDraft(form);
    vi.setSystemTime(new Date(deadline + SECOND));

    await form.user.click(confirmDelete(dialog));
    await settle(20);
    expect(form.actions(EVAL_ID, 'deleteDraft'), 'nothing sent while the breach fields are empty').toHaveLength(0);
    const open = dialogNamed('Delete draft');
    expect(breachCategory(open)).not.toBeNull();

    await chooseOption(form.user, breachCategory(open), 'Workload');
    await form.user.type(explanation(open), EXPLANATION);
    await form.user.click(confirmDelete(open));
    await settle(40);

    const sent = form.actions(EVAL_ID, 'deleteDraft');
    expect(sent).toHaveLength(1);
    expect(sent[0].body.breach).toEqual(expect.objectContaining({ breachCategoryId: CATEGORY.workload.id, explanation: EXPLANATION }));
  });

  // @spec UI-PAGE-ERR-013, UI-PAGE-ERR-014, EVAL-ACTIONS-007, SLA-BREACH-017
  it('on 422 BREACH_DOCUMENTATION_REQUIRED shows the breach fields with the categories from details and every field message, keeping the typed reason', async () => {
    const draft = draftDueAt(T0 + HOUR, { allowedActions: ['deleteDraft'] });
    const REASON_MESSAGE = 'Give a reason of at least 10 characters.';
    const detailsCategories = [
      { id: CATEGORY.other.id, label: 'Other', order: 3, kind: 'other' },
      { id: 'BRC-01JZZZZZZZZZZZZZZZZZZZZZZZ', label: 'Staffing gap', order: 1, kind: 'standard' },
    ];
    const breachError = reply(422, {
      error: {
        code: 'BREACH_DOCUMENTATION_REQUIRED',
        message: BREACH_REQUIRED_MESSAGE,
        fields: { 'breach.breachCategoryId': 'Choose one of the active breach categories.', 'breach.explanation': SHORT_EXPLANATION_MESSAGE, reason: REASON_MESSAGE },
        details: {
          requestId: 'req-breach-required',
          attemptId: draft.activeAttempt.attemptId ?? draft.slaAttempts[0].id,
          stageType: 'qas_submission',
          deadlineIso: draft.slaAttempts[0].deadlineIso,
          breachedAtIso: draft.slaAttempts[0].deadlineIso,
          categories: detailsCategories,
        },
      },
    });
    const form = await openScoringForm({ role: 'administrator', hash: `#/evaluations/${draft.id}`, records: [draft], actionResponders: { deleteDraft: [breachError] } });
    const dialog = await openDeleteDraft(form);
    await form.user.type(within(dialog).getByLabelText(/^Reason/i), TEXT.deleteReason);

    await form.user.click(confirmDelete(dialog));
    await settle(40);

    const open = dialogNamed('Delete draft');
    expect(open, 'the dialog stays open').not.toBeNull();
    expect(breachCategory(open)).not.toBeNull();
    expect(explanation(open)).not.toBeNull();
    expect(within(open).getByText(SHORT_EXPLANATION_MESSAGE)).toBeInTheDocument();
    expect(within(open).getByText('Choose one of the active breach categories.')).toBeInTheDocument();
    expect(within(open).getByText(REASON_MESSAGE), 'the other field messages render too').toBeInTheDocument();
    expect(within(open).getByLabelText(/^Reason/i)).toHaveValue(TEXT.deleteReason);
    expect(await optionLabels(form.user, breachCategory(open))).toEqual(['Staffing gap', 'Other']);
  });
});
