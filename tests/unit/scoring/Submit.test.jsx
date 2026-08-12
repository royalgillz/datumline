// App-level tests for Submit from the scoring form's pre-submission review
// step (build slice 4, sub-slice 4c, area C2): the `submit` action on an
// existing draft (baseVersion, configRevision, breach, duplicate
// acknowledgement), the create with `submit: true` for a form not yet
// created, the 2xx result (toast, `step` removed, the `pageModeFor` mode, a
// clean form, cleared breach fields) and each failure: 422
// BREACH_DOCUMENTATION_REQUIRED, 422 VALIDATION_FAILED with and without
// `details.duplicateMatches`, 409 STALE_VERSION, 409 CONFIG_CHANGED and the
// other codes of the UI-PAGE results table.
//
// Staged under tests/_pending/unit/scoring/; the 4c pre-flight moves it
// unchanged to tests/unit/scoring/, so the imports below are relative to that
// final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/scoring-form/scoring-form-design.md (Pre-Submission
// Review: Submit and its response table; Write Queue items 3, 4 and 6;
// Configuration Drift; Conflict Merge), the evaluation-page design (Results,
// Errors, and Conflicts), the evaluation-workflow design (Submission:
// submitPreview's `version`, `breachRequirement`, `duplicateMatches`,
// `configRevision`; the duplicate acknowledgement), the SLA design (Breach
// Documentation: the 422 body and "supplied but not required") and
// decisions G85 and G86 in docs/research/slice4/decisions-4.md. The breach
// re-run while the step is open is in
// tests/unit/evaluation/useActionRequirements.test.jsx.
//
// Partial in slice 4 (G85): EVAL-ACTIONS-006 and 007, SLA-BREACH-017 and
// 019, SLA-CLOCK-009 and UI-PAGE-ERR-013 are checked here for the review
// step only.
//
// The App is the black box (tests/unit/helpers/scoring-fixtures.js
// openScoringForm), fake timers at START_ISO (Thursday 2026-10-08 12:00 EDT).
//
// DOM contract (with the review-step tests of area C1): the review step is
// shown in place of the form at `?step=review`; its sections are the
// sections under the headings "Overdue", "Possible duplicates" and
// "Blocking issues"; the acknowledgement reason is the Textarea in Possible
// duplicates; the breach fields are a combobox "Breach category", a
// Textarea "Explanation" and, for kind `other`, "Other reason"; the buttons
// are "Submit for QA Lead review" and "Back to editing". The conflict merge
// applies with a button "Apply"; the drift notice reads "The Haven scoring
// configuration changed." (the program's name; the code HAVEN is accepted too)
// and is acknowledged with "I have reviewed these changes".
//
// Vitest project 'ui' (jsdom). Test data only: every name, MRN and ID is
// fictional.

import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { label, STATUS_LABELS } from '../../../src/ui/labels.js';
import { advance, deferred, reply, replyError } from '../../helpers/server/boot-fake-api.js';
import { validContent } from '../../helpers/server/eval-domain-fixtures.js';
import { bodyText } from '../../helpers/server/signin-app-harness.js';
import { ACTIVE_CATEGORY_DETAILS, BREACH_REQUIRED_MESSAGE, CATEGORY, SHORT_EXPLANATION_MESSAGE } from '../../helpers/server/sla-close-fixtures.js';
import { activeAttemptOf, deletedDraft, GUARD_MESSAGE, mainRegion, PEOPLE, storedAttempt, submittedForReview } from '../../helpers/ui/evaluation-projections.js';
import {
  chooseOption,
  closeScoringForm,
  DRAFT_CONFIG_REVISION,
  draftConfig,
  ENCOUNTER_LOCAL,
  EVAL_ID,
  fieldControl,
  guardDialog,
  idempotencyKey,
  NEW_FORM_HASH,
  NEW_ID,
  neverSubmittedDraft,
  openScoringForm,
  rate,
  scoringFormRoot,
  scorePanel,
  setEncounter,
  settle,
  typeInto,
} from '../helpers/scoring-fixtures.js';

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit: renderApp
// re-imports the App after vi.resetModules, which then reuses the transformed modules.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const SUBMIT_LABEL = 'Submit for QA Lead review';
const PREVIEW_PATH = '/api/evaluations/queries/submitPreview';
const ACK_REASON = 'Same call scored twice by mistake; keeping this one.';
const EXPLANATION = 'Recording access was blocked all morning.';
const OTHER_REASON = 'Vendor outage blocked recording access.';
const MRN = 'TST-0042-7781';
const DUPLICATE = Object.freeze({ id: 'EV-1029', status: 'submitted', mrnMasked: '****7781', qasNameSnapshot: 'Test QAS', canOpen: true });
const SECOND_DUPLICATE = Object.freeze({ id: 'EV-1031', status: 'draft', mrnMasked: '****7781', qasNameSnapshot: 'Test QAS Two', canOpen: false });

afterEach(() => {
  closeScoringForm();
});

const meta = () => ({ storeEpoch: '01JA4M3Z8KEPOCH00000000000', storeRev: 50 });

function hashQuery() {
  const hash = window.location.hash;
  const at = hash.indexOf('?');
  return new URLSearchParams(at === -1 ? '' : hash.slice(at + 1));
}

/**
 * The assigned QAS's never-submitted draft with every rubric rated, so the client validation passes and
 * Review and submit enters the step (scoring-form design, Pre-Submission Review, Entering the step item 1;
 * UI-SCORE-REVIEW-001, UI-SCORE-REVIEW-032).
 */
function readyDraft(overrides = {}) {
  return neverSubmittedDraft({ content: validContent(), ...overrides });
}

/** The assigned QAS's draft whose QAS Submission attempt passed its deadline an hour before START_ISO. */
function overdueDraft(overrides = {}) {
  const stored = storedAttempt({
    n: 1,
    stageType: 'qas_submission',
    owner: PEOPLE.qas,
    startedAtIso: '2026-10-08T06:00:00.000Z',
    dueSoonAtIso: '2026-10-08T14:30:00.000Z',
    deadlineIso: '2026-10-08T15:00:00.000Z',
    followUpAtIso: '2026-10-09T15:00:00.000Z',
  });
  return readyDraft({ slaAttempts: [stored], activeAttempt: activeAttemptOf(stored), ...overrides });
}

function breachRequirementOf(draft, categories = ACTIVE_CATEGORY_DETAILS) {
  const attempt = draft.slaAttempts[0];
  return { attemptId: attempt.id, stageType: 'qas_submission', deadlineIso: attempt.deadlineIso, categories: categories.map((c) => ({ ...c })) };
}

/**
 * A submitPreview answer. `version` and `evaluationId` follow the request
 * unless given; `fields` non-empty makes canSubmit false.
 */
function previewData({ evaluationId = EVAL_ID, version = 7, fields = {}, duplicateMatches = [], breachRequirement = null, configRevision = DRAFT_CONFIG_REVISION } = {}) {
  return {
    evaluationId,
    version,
    header: {
      programCode: 'HAVEN',
      careNavigatorId: null,
      careNavigatorNameSnapshot: 'Test Navigator One',
      mrnMasked: '****7781',
      encounterTypeNameSnapshot: 'Outbound follow-up',
      encounterLocal: '2026-10-08T09:30',
      timezone: 'America/New_York',
      sourceReference: null,
    },
    completion: { rated: 3, total: 3 },
    score: 93.3,
    scoreClassification: 'meets_standard',
    effectiveSeverity: 'meets_standard',
    flags: [],
    fields,
    duplicateMatches,
    breachRequirement,
    attempt: null,
    configRevision,
    rework: null,
    canSubmit: Object.keys(fields).length === 0,
  };
}

function previewReply(options) {
  return reply(200, { data: previewData(options), meta: meta() });
}

/** The section under the heading whose text is `name`, or null. */
function sectionNamed(name) {
  const heading = [...document.querySelectorAll('h1, h2, h3, h4')].find((h) => h.textContent.trim() === name);
  return heading ? (heading.closest('section') ?? heading.parentElement) : null;
}

function submitButton() {
  return screen.getByRole('button', { name: SUBMIT_LABEL });
}

function ackReason() {
  return within(sectionNamed('Possible duplicates')).getByRole('textbox');
}

function overdueField(label) {
  const section = sectionNamed('Overdue');
  if (!section) return null;
  return label === 'category' ? within(section).queryByRole('combobox', { name: /Breach category/i }) : within(section).queryByLabelText(label);
}

/** Fill a new form so it passes the client validation; the valid encounter queues the start save. */
async function fillNewForm(form, { startSave = 'failed' } = {}) {
  await chooseOption(form.user, fieldControl('Care Navigator'), 'Test Navigator One');
  await typeInto(form.user, 'MRN', MRN);
  await chooseOption(form.user, fieldControl('Encounter type'), 'Outbound follow-up');
  await rate(form.user, 'L1', 5);
  await rate(form.user, 'L2', 5);
  await rate(form.user, 'L3', 4);
  await setEncounter(ENCOUNTER_LOCAL);
  await settle(40);
  expect(form.creates(), `the start save was sent (${startSave})`).toHaveLength(1);
}

async function openReview(form) {
  await form.user.click(within(scorePanel()).getByRole('button', { name: /Review and submit/i }));
  await settle(40);
}

async function submit(form) {
  await form.user.click(submitButton());
  await settle(40);
}

async function fillBreach(form, { category = 'Workload', explanation = EXPLANATION, otherReason } = {}) {
  await chooseOption(form.user, overdueField('category'), category);
  if (otherReason) await form.user.type(overdueField(/^Other reason/i), otherReason);
  await form.user.type(overdueField(/^Explanation/i), explanation);
  await settle(10);
}

function submitted(overrides = {}) {
  return submittedForReview({ version: 8, allowedActions: [], ...overrides });
}

function submitOk(overrides) {
  return reply(200, { data: submitted(overrides), effects: { created: [], changed: [] }, meta: { ...meta(), auditEventIds: [], idempotentReplay: false } });
}

function previews(form) {
  return form.fake.requestsTo('POST', PREVIEW_PATH);
}

/** Open the QAS's draft at its page with the given preview and action answers. */
async function openDraft({ draft = readyDraft(), preview, actionResponders = {}, draftConfigs } = {}) {
  const holder = {};
  const previewResponder = typeof preview === 'function' ? (request) => preview(request, holder.form) : () => previewReply(preview ?? {});
  holder.form = await openScoringForm({ hash: `#/evaluations/${draft.id}`, records: [draft], previewResponder, actionResponders, draftConfigs });
  return holder.form;
}

// ---------------------------------------------------------------------------

describe('what Submit sends for an existing draft', () => {
  // @spec UI-SCORE-SUBMIT-001
  it("sends submit with baseVersion equal to the preview's version, which is the confirmed version after the pre-save", async () => {
    // L3 unrated until the edit below, which completes the draft and leaves it dirty.
    const form = await openDraft({
      draft: neverSubmittedDraft(),
      preview: (request, f) => previewReply({ version: f.server.records.get(EVAL_ID).version }),
      actionResponders: { submit: [submitOk()] },
    });
    await rate(form.user, 'L3', 4);

    await openReview(form);
    const saves = form.actions(EVAL_ID, 'update');
    expect(saves, 'the pending edit is saved first').toHaveLength(1);
    const confirmed = form.server.records.get(EVAL_ID).version;
    expect(confirmed).toBe(8);

    await submit(form);
    const sent = form.actions(EVAL_ID, 'submit');
    expect(sent).toHaveLength(1);
    expect(sent[0].body.baseVersion).toBe(confirmed);
    expect(sent[0].body.breach ?? null, 'no breach while the stage is within its deadline').toBeNull();
  });

  // @spec UI-SCORE-SUBMIT-001
  it("re-runs the preview before enabling Submit when the preview's version differs from the confirmed version", async () => {
    const second = deferred();
    let calls = 0;
    const form = await openDraft({
      preview: () => {
        calls += 1;
        return calls === 1 ? previewReply({ version: 6 }) : second;
      },
      actionResponders: { submit: [submitOk()] },
    });

    await openReview(form);
    expect(previews(form), 'the preview runs again').toHaveLength(2);
    expect(previews(form)[1].body).toEqual(expect.objectContaining({ evaluationId: EVAL_ID }));
    expect(submitButton(), 'Submit stays disabled until the re-run returns').toBeDisabled();

    await act(async () => {
      second.release(previewReply({ version: 7 }));
    });
    await settle(30);
    expect(submitButton()).toBeEnabled();

    await submit(form);
    expect(form.actions(EVAL_ID, 'submit')[0].body.baseVersion).toBe(7);
  });

  // @spec UI-SCORE-SUBMIT-002
  it('includes the pinned configRevision in the submit of a never-submitted draft', async () => {
    const form = await openDraft({ actionResponders: { submit: [submitOk()] } });
    await openReview(form);
    await submit(form);

    expect(form.actions(EVAL_ID, 'submit')[0].body.configRevision).toBe(DRAFT_CONFIG_REVISION);
  });

  // @spec UI-SCORE-SUBMIT-004
  it('includes duplicateAcknowledgement with the matched IDs and the reason when the preview returned matches', async () => {
    const form = await openDraft({ preview: { duplicateMatches: [DUPLICATE, SECOND_DUPLICATE] }, actionResponders: { submit: [submitOk()] } });
    await openReview(form);
    await form.user.type(ackReason(), ACK_REASON);
    await submit(form);

    const body = form.actions(EVAL_ID, 'submit')[0].body;
    expect(body.duplicateAcknowledgement).toEqual({ matchedEvaluationIds: expect.arrayContaining(['EV-1029', 'EV-1031']), reason: ACK_REASON });
    expect(body.duplicateAcknowledgement.matchedEvaluationIds).toHaveLength(2);
  });

  // @spec UI-SCORE-SUBMIT-003, SLA-CLOCK-009, EVAL-ACTIONS-006
  it('includes the collected breach documentation when actionRequirements reports breach required at send time', async () => {
    const draft = overdueDraft();
    const form = await openDraft({ draft, preview: { breachRequirement: breachRequirementOf(draft) }, actionResponders: { submit: [submitOk()] } });
    await openReview(form);
    await fillBreach(form, { category: 'Other', otherReason: OTHER_REASON });
    await submit(form);

    const sent = form.actions(EVAL_ID, 'submit');
    expect(sent).toHaveLength(1);
    expect(sent[0].body.breach).toEqual(
      expect.objectContaining({ breachCategoryId: CATEGORY.other.id, explanation: EXPLANATION, otherReason: OTHER_REASON }),
    );
  });
});

describe('create with submit for a form not yet created', () => {
  // @spec UI-SCORE-SUBMIT-005, UI-SCORE-SUBMIT-002, UI-SCORE-SUBMIT-006, UI-SCORE-SUBMIT-007, EVAL-CREATE-007
  it('sends the create with submit: true, exactly the previewed content and the pinned configRevision under a new Idempotency-Key', async () => {
    const created = submittedForReview({ id: NEW_ID, version: 1, allowedActions: [] });
    const form = await openScoringForm({
      hash: NEW_FORM_HASH,
      // The start save fails finally, so the form is still not created at review.
      createResponders: [
        replyError(500, 'INTERNAL_ERROR', 'Something went wrong on the server.'),
        reply(201, { data: created, meta: meta() }, { headers: { Location: `/api/evaluations/${NEW_ID}` } }),
      ],
      previewResponder: () => previewReply({ evaluationId: null, version: null }),
    });
    await chooseOption(form.user, fieldControl('Care Navigator'), 'Test Navigator One');
    await typeInto(form.user, 'MRN', MRN);
    await chooseOption(form.user, fieldControl('Encounter type'), 'Outbound follow-up');
    await rate(form.user, 'L1', 5);
    await rate(form.user, 'L2', 5);
    await rate(form.user, 'L3', 4);
    await setEncounter(ENCOUNTER_LOCAL);
    await settle(40);
    expect(form.creates(), 'the start save was sent and failed').toHaveLength(1);
    const startSaveKey = form.creates()[0].headers['idempotency-key'];

    const before = previews(form).length;
    await openReview(form);
    const preview = previews(form)[before];
    expect(preview.body.evaluationId ?? null).toBeNull();
    await submit(form);

    const creates = form.creates();
    expect(creates).toHaveLength(2);
    const sent = creates[1];
    expect(sent.body.submit).toBe(true);
    expect(sent.body.programCode).toBe('HAVEN');
    expect(sent.body.content, 'exactly the previewed content').toEqual(preview.body.contentPatch);
    expect(sent.body.configRevision).toBe(DRAFT_CONFIG_REVISION);
    expect(sent.headers['idempotency-key']).toBeTruthy();
    expect(sent.headers['idempotency-key'], 'a new intent with its own key').not.toBe(startSaveKey);

    expect(bodyText()).toContain(`${NEW_ID} submitted for QA Lead review`);
    expect(window.location.hash.startsWith(`#/evaluations/${NEW_ID}`)).toBe(true);
    expect(hashQuery().has('step')).toBe(false);
  });

  // @spec UI-SCORE-SUBMIT-005, EVAL-CREATE-007
  it('a retryable failure of the create with submit: true is sent again by Retry with the same Idempotency-Key and the identical body', async () => {
    const created = submittedForReview({ id: NEW_ID, version: 1, allowedActions: [] });
    const form = await openScoringForm({
      hash: NEW_FORM_HASH,
      createResponders: [
        replyError(500, 'INTERNAL_ERROR', 'Something went wrong on the server.'),
        replyError(503, 'STORE_BUSY', 'The store is busy. Try again.'),
        reply(201, { data: created, meta: meta() }, { headers: { Location: `/api/evaluations/${NEW_ID}` } }),
      ],
      previewResponder: () => previewReply({ evaluationId: null, version: null }),
    });
    await fillNewForm(form);
    await openReview(form);
    await submit(form);

    expect(form.creates()).toHaveLength(2);
    const failed = form.creates()[1];
    expect(failed.body.submit).toBe(true);
    const step = document.querySelector('[data-slot="review-step"]');
    expect(step, 'still on the review step').not.toBeNull();
    await form.user.click(within(step).getByRole('button', { name: 'Retry' }));
    await settle(40);

    const creates = form.creates();
    expect(creates).toHaveLength(3);
    expect(creates[2].headers['idempotency-key'], 'Retry reuses the key').toBe(failed.headers['idempotency-key']);
    expect(creates[2].body, 'Retry sends the identical body').toEqual(failed.body);
    expect(bodyText()).toContain(`${NEW_ID} submitted for QA Lead review`);
  });

  // @spec EVAL-CREATE-015
  it('sends no second create when Submit is chosen while the start save is in flight, and sends submit once the create returns', async () => {
    const held = deferred();
    const form = await openScoringForm({
      hash: NEW_FORM_HASH,
      createResponders: [() => held],
      actionResponders: { submit: [submitOk({ id: NEW_ID, version: 2 })] },
      previewResponder: () => previewReply({ evaluationId: null, version: null }),
    });
    await fillNewForm(form, { startSave: 'in flight' });
    await openReview(form);
    expect(hashQuery().get('step')).toBe('review');
    await submit(form);

    expect(form.creates(), 'no second create while the first is out').toHaveLength(1);
    expect(form.actions(NEW_ID, 'submit'), 'no submit before the create returns').toHaveLength(0);

    await act(async () => {
      held.release(form.acceptCreate(form.creates()[0]));
    });
    await settle(60);

    expect(form.creates()).toHaveLength(1);
    const submits = form.actions(NEW_ID, 'submit');
    expect(submits).toHaveLength(1);
    expect(submits[0].body.baseVersion, 'the created version').toBe(1);
    expect(submits[0].body.configRevision).toBe(DRAFT_CONFIG_REVISION);
  });
});

describe('a 2xx result', () => {
  // @spec UI-SCORE-SUBMIT-006, UI-SCORE-SUBMIT-007, UI-SCORE-SUBMIT-008, UI-SCORE-SUBMIT-009, SLA-BREACH-019
  it("shows the toast, removes step, switches to the returned record's mode, leaves the form clean and clears the breach fields", async () => {
    const draft = overdueDraft();
    // The response shows the QAS attempt closed compliant with breach null (documentation supplied but not required).
    const form = await openDraft({ draft, preview: { breachRequirement: breachRequirementOf(draft) }, actionResponders: { submit: [submitOk()] } });
    await openReview(form);
    expect(hashQuery().get('step')).toBe('review');
    await fillBreach(form);

    await submit(form);

    expect(bodyText()).toContain(`${EVAL_ID} submitted for QA Lead review`);
    expect(hashQuery().has('step')).toBe(false);
    expect(window.location.hash.startsWith(`#/evaluations/${EVAL_ID}`), 'stays on the record').toBe(true);
    expect(mainRegion().querySelector('[data-page-mode]')?.getAttribute('data-page-mode')).toBe('read');
    expect(sectionNamed('Overdue')).toBeNull();
    expect(screen.queryByLabelText(/^Explanation/i)).toBeNull();
    expect(bodyText(), 'the typed breach explanation is not kept anywhere').not.toContain(EXPLANATION);

    await form.navigateTo('#/work');
    expect(guardDialog(), 'a clean form raises no unsaved-changes guard').toBeNull();
    expect(window.location.hash).toBe('#/work');
  });
});

describe('failures', () => {
  // @spec UI-SCORE-SUBMIT-010, EVAL-ACTIONS-007, SLA-BREACH-017, UI-PAGE-ERR-013
  it('on 422 BREACH_DOCUMENTATION_REQUIRED shows the Overdue section with its messages and the categories from details, keeping every input', async () => {
    const draft = readyDraft();
    const breachError = reply(422, {
      error: {
        code: 'BREACH_DOCUMENTATION_REQUIRED',
        message: BREACH_REQUIRED_MESSAGE,
        fields: { 'breach.breachCategoryId': 'Choose one of the active breach categories.', 'breach.explanation': SHORT_EXPLANATION_MESSAGE },
        details: {
          requestId: 'req-breach-required',
          attemptId: draft.slaAttempts[0].id,
          stageType: 'qas_submission',
          deadlineIso: draft.slaAttempts[0].deadlineIso,
          breachedAtIso: draft.slaAttempts[0].deadlineIso,
          categories: [
            { id: CATEGORY.other.id, label: 'Other', order: 2, kind: 'other' },
            { id: CATEGORY.workload.id, label: 'Workload', order: 1, kind: 'standard' },
          ],
        },
      },
    });
    const form = await openDraft({ draft, preview: { duplicateMatches: [DUPLICATE] }, actionResponders: { submit: [breachError] } });
    await openReview(form);
    await form.user.type(ackReason(), ACK_REASON);
    expect(sectionNamed('Overdue')).toBeNull();

    await submit(form);

    expect(hashQuery().get('step'), 'still on the review step').toBe('review');
    const overdue = sectionNamed('Overdue');
    expect(overdue, 'the Overdue section appears').not.toBeNull();
    expect(within(overdue).getByText(SHORT_EXPLANATION_MESSAGE)).toBeInTheDocument();
    expect(within(overdue).getByText('Choose one of the active breach categories.')).toBeInTheDocument();
    expect(ackReason()).toHaveValue(ACK_REASON);

    await form.user.click(overdueField('category'));
    expect(screen.getAllByRole('option').map((o) => o.textContent.trim())).toEqual(['Workload', 'Other']);
    await form.user.keyboard('{Escape}');
  });

  // The review-step half of UI-PAGE-ERR-014 (evaluation-page design, Results, Errors, and Conflicts: "other
  // field messages render too; every typed value is kept").
  // @spec UI-PAGE-ERR-014, UI-SCORE-SUBMIT-010
  it('on 422 BREACH_DOCUMENTATION_REQUIRED also renders the other field messages in error.fields, keeping every input', async () => {
    const draft = readyDraft();
    const REASON_MESSAGE = 'Give a reason of at least 10 characters for submitting despite the possible duplicates.';
    const breachError = reply(422, {
      error: {
        code: 'BREACH_DOCUMENTATION_REQUIRED',
        message: BREACH_REQUIRED_MESSAGE,
        fields: { 'breach.explanation': SHORT_EXPLANATION_MESSAGE, 'duplicateAcknowledgement.reason': REASON_MESSAGE },
        details: {
          requestId: 'req-breach-required',
          attemptId: draft.slaAttempts[0].id,
          stageType: 'qas_submission',
          deadlineIso: draft.slaAttempts[0].deadlineIso,
          breachedAtIso: draft.slaAttempts[0].deadlineIso,
          categories: [{ id: CATEGORY.workload.id, label: 'Workload', order: 1, kind: 'standard' }],
        },
      },
    });
    const form = await openDraft({ draft, preview: { duplicateMatches: [DUPLICATE] }, actionResponders: { submit: [breachError] } });
    await openReview(form);
    await form.user.type(ackReason(), ACK_REASON);

    await submit(form);

    expect(hashQuery().get('step')).toBe('review');
    expect(within(sectionNamed('Overdue')).getByText(SHORT_EXPLANATION_MESSAGE)).toBeInTheDocument();
    expect(bodyText(), 'the message of a field outside the breach fields').toContain(REASON_MESSAGE);
    expect(ackReason()).toHaveValue(ACK_REASON);
  });

  // @spec UI-SCORE-SUBMIT-011
  it('on 422 VALIDATION_FAILED with details.duplicateMatches shows those matches and keeps the acknowledgement reason', async () => {
    const newMatches = replyError(422, 'VALIDATION_FAILED', 'A possible duplicate needs your acknowledgement.', { duplicateMatches: [DUPLICATE, SECOND_DUPLICATE] });
    const form = await openDraft({ preview: { duplicateMatches: [DUPLICATE] }, actionResponders: { submit: [newMatches] } });
    await openReview(form);
    await form.user.type(ackReason(), ACK_REASON);
    expect(within(sectionNamed('Possible duplicates')).queryByText(SECOND_DUPLICATE.id)).toBeNull();

    await submit(form);

    const duplicates = sectionNamed('Possible duplicates');
    expect(within(duplicates).getByText(DUPLICATE.id)).toBeInTheDocument();
    expect(within(duplicates).getByText(SECOND_DUPLICATE.id)).toBeInTheDocument();
    expect(ackReason()).toHaveValue(ACK_REASON);
    expect(hashQuery().get('step')).toBe('review');
  });

  // @spec UI-SCORE-SUBMIT-012
  it('on 422 VALIDATION_FAILED without duplicateMatches updates Blocking issues from fields', async () => {
    const message = 'Explain a rating of 1 or 2 in at least 10 characters.';
    const failed = reply(422, {
      error: { code: 'VALIDATION_FAILED', message: 'Some fields need attention.', fields: { 'content.results.L2.comment': message }, details: { requestId: 'req-validation' } },
    });
    const form = await openDraft({ actionResponders: { submit: [failed] } });
    await openReview(form);
    expect(sectionNamed('Blocking issues')?.textContent ?? '').not.toContain(message);

    await submit(form);

    const issues = sectionNamed('Blocking issues');
    expect(issues, 'the Blocking issues section').not.toBeNull();
    expect(within(issues).getByText(message, { exact: false })).toBeInTheDocument();
    expect(hashQuery().get('step')).toBe('review');
  });

  // @spec UI-SCORE-SUBMIT-013, UI-SCORE-SUBMIT-015
  it('on 409 STALE_VERSION closes the review step back to the form, runs the conflict merge, and keeps the breach and acknowledgement inputs for the next review', async () => {
    const draft = overdueDraft();
    const latest = { ...draft, version: 8, content: { ...draft.content, overallComment: 'Edited in another tab before submit.' } };
    let form = null;
    const stale = (request) => {
      form.server.records.set(EVAL_ID, latest);
      return replyError(409, 'STALE_VERSION', 'EV-1034 changed while you were working.', { latest, baseVersion: request.body?.baseVersion ?? null });
    };
    form = await openDraft({
      draft,
      preview: (request, f) => previewReply({ version: f.server.records.get(EVAL_ID).version, duplicateMatches: [DUPLICATE], breachRequirement: breachRequirementOf(draft) }),
      actionResponders: { submit: [stale] },
    });
    await openReview(form);
    await form.user.type(ackReason(), ACK_REASON);
    await fillBreach(form);

    await submit(form);

    expect(hashQuery().has('step'), 'the review step closed').toBe(false);
    expect(scoringFormRoot(), 'back on the scoring form').not.toBeNull();
    const apply = screen.getByRole('button', { name: /^Apply$/ });
    expect(form.actions(EVAL_ID, 'submit'), 'never retried automatically').toHaveLength(1);

    await form.user.click(apply);
    await settle(30);
    await openReview(form);

    expect(hashQuery().get('step')).toBe('review');
    expect(ackReason()).toHaveValue(ACK_REASON);
    expect(overdueField(/^Explanation/i)).toHaveValue(EXPLANATION);
  });

  // @spec UI-SCORE-SUBMIT-014, UI-SCORE-SUBMIT-015
  it('on 409 CONFIG_CHANGED closes the review step back to the form with the drift notice, and keeps the inputs for the next review', async () => {
    const NEW_REVISION = 'cfg-9a3f0c7e21b4d685';
    const config = draftConfig('HAVEN');
    const draft = overdueDraft();
    let form = null;
    const changed = () => {
      config.configRevision = NEW_REVISION;
      return replyError(409, 'CONFIG_CHANGED', 'The scoring configuration changed. Review the changes before you submit.', { configRevision: NEW_REVISION });
    };
    form = await openDraft({
      draft,
      draftConfigs: { HAVEN: config },
      preview: () => previewReply({ duplicateMatches: [DUPLICATE], breachRequirement: breachRequirementOf(draft), configRevision: config.configRevision }),
      actionResponders: { submit: [changed] },
    });
    await openReview(form);
    await form.user.type(ackReason(), ACK_REASON);
    await fillBreach(form);

    await submit(form);

    expect(hashQuery().has('step'), 'the review step closed').toBe(false);
    expect(scoringFormRoot()).not.toBeNull();
    // "{program}" is the program's name, Haven; its code HAVEN, as in the design's example, is accepted too (UI-SCORE-DRIFT-005).
    expect(bodyText()).toMatch(/The (Haven|HAVEN) scoring configuration changed\./);

    const acknowledge = screen.queryByRole('button', { name: /I have reviewed these changes/i }) ?? screen.getByRole('checkbox', { name: /I have reviewed these changes/i });
    await form.user.click(acknowledge);
    await settle(40);
    await openReview(form);

    expect(hashQuery().get('step')).toBe('review');
    expect(ackReason()).toHaveValue(ACK_REASON);
    expect(overdueField(/^Explanation/i)).toHaveValue(EXPLANATION);
  });

  // @spec UI-SCORE-SUBMIT-016
  it.each([
    ['500 INTERNAL_ERROR', () => replyError(500, 'INTERNAL_ERROR', 'Something went wrong on the server.'), 'req-internal-error'],
    ['409 IDEMPOTENCY_CONFLICT', () => replyError(409, 'IDEMPOTENCY_CONFLICT', 'This request key was already used with a different body.'), 'This change was already sent with different details.'],
  ])('handles %s as the UI-PAGE results table specifies, keeping the inputs', async (_name, failure, shown) => {
    const form = await openDraft({ preview: { duplicateMatches: [DUPLICATE] }, actionResponders: { submit: [failure()] } });
    await openReview(form);
    await form.user.type(ackReason(), ACK_REASON);

    await submit(form);

    expect(bodyText()).toContain(shown);
    expect(hashQuery().get('step'), 'still on the review step').toBe('review');
    expect(ackReason()).toHaveValue(ACK_REASON);
    expect(form.actions(EVAL_ID, 'submit')).toHaveLength(1);
  });
});

describe('the other codes of the UI-PAGE results table, answered to a Submit from the review step', () => {
  /** The open review step of the ready draft with the acknowledgement reason typed, Submit answered by `responders`. */
  let opened = null; // the open form, for a responder that changes the stored record first
  async function submitInto(...responders) {
    const form = await openDraft({ preview: { duplicateMatches: [DUPLICATE] }, actionResponders: { submit: responders } });
    opened = form;
    await openReview(form);
    await form.user.type(ackReason(), ACK_REASON);
    await submit(form);
    return form;
  }

  /** The open review step of the ready draft with nothing typed in it (no matches, no breach), Submit answered by `responders`. */
  async function submitPlain(...responders) {
    const form = await openDraft({ actionResponders: { submit: responders } });
    opened = form;
    await openReview(form);
    await submit(form);
    return form;
  }

  const alertWith = (text) => screen.queryAllByRole('alert').find((el) => el.textContent.includes(text)) ?? null;
  const reads = (form) => form.fake.requests.filter((r) => r.method === 'GET' && r.path === `/api/evaluations/${EVAL_ID}`);
  const reauthDialog = () =>
    [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].find((d) => (d.textContent ?? '').includes('Sign in again')) ?? null;

  async function waitTwoMinutes() {
    await act(async () => {
      await advance(120_000);
    });
    await settle(20);
  }

  // @spec UI-SCORE-SUBMIT-016
  it.each([
    ['500 INTERNAL_ERROR', 'INTERNAL_ERROR', 'Something went wrong on the server.'],
    ['500 INTEGRITY_VIOLATION', 'INTEGRITY_VIOLATION', 'The data store failed an integrity check.'],
  ])('on %s shows a danger message as written with its request ID, keeps the inputs and never resends', async (_name, code, message) => {
    const form = await submitInto(replyError(500, code, message));

    const alert = alertWith(message);
    expect(alert, 'a danger banner (role alert) with the message as written').not.toBeNull();
    expect(alert.className).toMatch(/status-danger/);
    expect(alert.textContent).toContain(`req-${code.toLowerCase().replace(/_/g, '-')}`);
    expect(within(alert).getByRole('button', { name: 'Copy request ID' })).toBeTruthy();
    expect(hashQuery().get('step'), 'still on the review step').toBe('review');
    expect(ackReason()).toHaveValue(ACK_REASON);
    await waitTwoMinutes();
    expect(form.actions(EVAL_ID, 'submit'), 'never resent by itself').toHaveLength(1);
  });

  // @spec UI-SCORE-SUBMIT-016
  it('on 409 IDEMPOTENCY_CONFLICT shows the design text, keeps the reason, and the next Submit is a new change under a new key', async () => {
    const form = await submitInto(replyError(409, 'IDEMPOTENCY_CONFLICT', 'This request key was already used with a different body.'), submitOk());

    expect(bodyText()).toContain('This change was already sent with different details.');
    expect(ackReason()).toHaveValue(ACK_REASON);
    expect(submitButton()).toBeEnabled();

    await submit(form);
    const sent = form.actions(EVAL_ID, 'submit');
    expect(sent).toHaveLength(2);
    expect(idempotencyKey(sent[1]), 'a new intent').toBeTruthy();
    expect(idempotencyKey(sent[1])).not.toBe(idempotencyKey(sent[0]));
    expect(sent[1].body.duplicateAcknowledgement).toMatchObject({ reason: ACK_REASON });
  });

  // With nothing typed in the step, a refused Submit whose action left `allowedActions` takes the clean-surface
  // path: the page applies `pageModeFor` to the refetched record at once (UI-PAGE-KEEP-011), as a clean More
  // actions dialog closes (scoring-form design, Submit table "Other codes").
  // @spec UI-SCORE-SUBMIT-016
  it('on 409 INVALID_TRANSITION with nothing typed in the step refetches the record and the page applies pageModeFor to it', async () => {
    const SUBMITTED_AT = '2026-10-08T15:40:00.000Z';
    const form = await submitPlain(() => {
      opened.server.records.set(EVAL_ID, submitted({ updatedByUserId: PEOPLE.qas.id, updatedAtIso: SUBMITTED_AT }));
      return replyError(409, 'INVALID_TRANSITION', 'This action is not allowed in the current state.');
    });
    await settle(40);

    expect(reads(form).length, 'the record is refetched after the refusal').toBeGreaterThanOrEqual(2);
    expect(scoringFormRoot(), 'the page left score mode').toBeNull();
    expect(mainRegion().querySelector('[data-page-mode="score"]')).toBeNull();
    expect(mainRegion().textContent).toContain(label(STATUS_LABELS, 'submitted'));
    await waitTwoMinutes();
    expect(form.actions(EVAL_ID, 'submit')).toHaveLength(1);
  });

  // @spec UI-SCORE-SUBMIT-016, UI-PAGE-ERR-026
  it('on 403 NOT_CURRENT_OWNER with nothing typed in the step refetches the record and "{owner} now owns this stage." stays readable after the page leaves score mode', async () => {
    const form = await submitPlain(() => {
      const owned = storedAttempt({ n: 1, stageType: 'qas_submission', owner: PEOPLE.qa_lead });
      opened.server.records.set(EVAL_ID, readyDraft({ version: 8, slaAttempts: [owned], activeAttempt: activeAttemptOf(owned), allowedActions: [] }));
      return replyError(403, 'NOT_CURRENT_OWNER', 'Another user now owns this stage.');
    });
    await settle(40);

    expect(reads(form).length, 'the record is refetched').toBeGreaterThanOrEqual(2);
    expect(scoringFormRoot(), 'the page left score mode').toBeNull();
    expect(bodyText()).toContain(`${PEOPLE.qa_lead.name} now owns this stage.`);
    expect(form.actions(EVAL_ID, 'submit')).toHaveLength(1);
  });

  // Typed review-step text (scoring-form design, Pre-Submission Review: Typed review-step text).
  const preservedBlock = () => {
    const title = [...document.querySelectorAll('p')].find((p) => p.textContent.trim() === `Your text for ${EVAL_ID}`);
    return title?.parentElement ?? null;
  };
  const scoreMode = () => mainRegion().querySelector('[data-page-mode="score"]');
  const NO_LONGER = /Submit for QA Lead review is no longer available: /;

  async function dismissPreserved(form) {
    await form.user.click(within(preservedBlock()).getByRole('button', { name: 'Dismiss' }));
    await settle(40);
  }

  // @spec UI-SCORE-SUBMIT-017
  it('holds the record while the step holds typed text: a live update keeps the page in score mode with the step and its reason', async () => {
    const form = await openDraft({ preview: { duplicateMatches: [DUPLICATE] } });
    await openReview(form);
    await form.user.type(ackReason(), ACK_REASON);
    // Held without marking the form dirty: no "Unsaved changes" anywhere.
    expect(bodyText(), 'the form is not marked dirty').not.toContain('Unsaved changes');

    await form.replaceRecord(deletedDraft({ id: EVAL_ID, version: 8, content: validContent() }));

    expect(scoreMode(), 'the page keeps score mode').not.toBeNull();
    expect(hashQuery().get('step'), 'the step stays open').toBe('review');
    expect(ackReason()).toHaveValue(ACK_REASON);
    expect(bodyText()).not.toContain('Unsaved changes');
    await waitTwoMinutes();
    expect(form.writes(), 'a held record sends nothing by itself').toHaveLength(0);
  });

  // @spec UI-SCORE-SUBMIT-017
  it.each([
    ['the breach explanation', async (form) => form.user.type(overdueField(/^Explanation/i), EXPLANATION), () => overdueField(/^Explanation/i), EXPLANATION],
    [
      'the other reason',
      async (form) => {
        await chooseOption(form.user, overdueField('category'), 'Other');
        await form.user.type(overdueField(/^Other reason/i), OTHER_REASON);
      },
      () => overdueField(/^Other reason/i),
      OTHER_REASON,
    ],
  ])('holds the record while only %s holds text: a live update keeps score mode and the step', async (_label, typeIt, field, text) => {
    const draft = overdueDraft();
    const form = await openDraft({ draft, preview: { breachRequirement: breachRequirementOf(draft) } });
    await openReview(form);
    await typeIt(form);
    await settle(10);
    expect(bodyText(), 'the form is not marked dirty').not.toContain('Unsaved changes');

    await form.replaceRecord(deletedDraft({ id: EVAL_ID, version: 8, content: draft.content }));

    expect(scoreMode(), 'the page keeps score mode').not.toBeNull();
    expect(hashQuery().get('step'), 'the step stays open').toBe('review');
    expect(field()).toHaveValue(text);
    expect(form.writes(), 'a held record sends nothing by itself').toHaveLength(0);
  });

  // Leaving drops the step's text as surely as a dirty field's (scoring-form design, Typed review-step text).
  // @spec UI-SCORE-SUBMIT-020, UI-NAV-DIRTY-025
  it('asks before leaving the page while only the step holds typed text, with no Save and leave, and Stay keeps the text', async () => {
    const form = await openDraft({ preview: { duplicateMatches: [DUPLICATE] } });
    await openReview(form);
    await form.user.type(ackReason(), ACK_REASON);

    await form.user.click(within(document.body).getAllByRole('link', { name: 'My Work' })[0]);
    await settle(20);
    const dialog = guardDialog();
    expect(dialog, 'the unsaved-changes guard asks first').not.toBeNull();
    expect(dialog.textContent).toContain('Leave without saving?');
    expect(within(dialog).queryByRole('button', { name: 'Save and leave' }), 'a save cannot keep the step text').toBeNull();
    await form.user.click(within(dialog).getByRole('button', { name: 'Stay' }));
    await settle(20);
    expect(window.location.hash).toContain(`#/evaluations/${EVAL_ID}`);
    expect(ackReason()).toHaveValue(ACK_REASON);
    expect(form.writes(), 'asking sends nothing').toHaveLength(0);

    await form.user.click(within(document.body).getAllByRole('link', { name: 'My Work' })[0]);
    await settle(20);
    await form.user.click(within(guardDialog()).getByRole('button', { name: 'Leave without saving' }));
    await settle(20);
    expect(window.location.hash).toBe('#/work');
  });

  // The step's text is in the form's typed text in the guard registry, which a forced move keeps on screen.
  // @spec UI-SCORE-SUBMIT-020
  it("keeps the step's typed text in the registry: when the record goes away while only the step holds text, the kept text holds the reason", async () => {
    const form = await openDraft({ preview: { duplicateMatches: [DUPLICATE] } });
    await openReview(form);
    await form.user.type(ackReason(), ACK_REASON);

    await form.removeRecord(EVAL_ID);
    await advance(10);
    await settle(20);

    expect(mainRegion().textContent).toContain('This record is not available to you');
    const block = within(mainRegion()).getByRole('button', { name: 'Copy text' }).closest('div.flex.flex-col');
    expect(block?.textContent ?? '').toContain(`Reason for submitting anyway: ${ACK_REASON}`);
    expect(form.writes(), 'keeping the text sends nothing').toHaveLength(0);
  });

  // @spec UI-SCORE-SUBMIT-018, UI-SCORE-SUBMIT-019
  it('on 409 INVALID_TRANSITION with a typed reason closes the step into the preserved-text state with the reason, and Dismiss lets the page apply pageModeFor', async () => {
    const form = await submitInto(() => {
      opened.server.records.set(EVAL_ID, submitted({ updatedByUserId: PEOPLE.qas.id, updatedAtIso: '2026-10-08T15:40:00.000Z' }));
      return replyError(409, 'INVALID_TRANSITION', 'This action is not allowed in the current state.');
    });
    await settle(40);

    expect(hashQuery().has('step'), 'the step closed').toBe(false);
    expect(scoreMode(), 'the page keeps score mode while the text shows').not.toBeNull();
    expect(bodyText()).toMatch(NO_LONGER);
    const block = preservedBlock();
    expect(block, 'the preserved-text block').not.toBeNull();
    expect(block.textContent).toContain(`Reason for submitting anyway: ${ACK_REASON}`);
    // The form's typed text first, then the step's.
    expect(block.textContent).toContain(`MRN: ${MRN}`);
    expect(block.textContent.indexOf(`MRN: ${MRN}`)).toBeLessThan(block.textContent.indexOf('Reason for submitting anyway:'));
    expect(within(block).getByRole('button', { name: 'Copy text' })).toBeTruthy();
    expect(form.actions(EVAL_ID, 'submit'), 'never resent').toHaveLength(1);

    await dismissPreserved(form);
    expect(scoringFormRoot(), 'the page left score mode').toBeNull();
    expect(mainRegion().textContent).toContain(label(STATUS_LABELS, 'submitted'));
  });

  // @spec UI-SCORE-SUBMIT-018, UI-PAGE-ERR-026
  it('on 403 NOT_CURRENT_OWNER with a typed reason keeps the reason and says who now owns the stage', async () => {
    await submitInto(() => {
      const owned = storedAttempt({ n: 1, stageType: 'qas_submission', owner: PEOPLE.qa_lead });
      opened.server.records.set(EVAL_ID, readyDraft({ version: 8, slaAttempts: [owned], activeAttempt: activeAttemptOf(owned), allowedActions: [] }));
      return replyError(403, 'NOT_CURRENT_OWNER', 'Another user now owns this stage.');
    });
    await settle(40);

    expect(scoreMode()).not.toBeNull();
    expect(bodyText()).toMatch(NO_LONGER);
    expect(bodyText()).toContain(`${PEOPLE.qa_lead.name} now owns this stage.`);
    expect(preservedBlock()?.textContent).toContain(ACK_REASON);
  });

  // @spec UI-SCORE-SUBMIT-017, UI-SCORE-SUBMIT-018, UI-SCORE-SUBMIT-019
  it('after a live delete, Submit meets 409 STALE_VERSION and the reason and the breach explanation stay copyable until Dismiss', async () => {
    const draft = overdueDraft();
    const gone = deletedDraft({ id: EVAL_ID, version: 8, content: draft.content });
    let form = null;
    form = await openDraft({
      draft,
      preview: (request, f) => previewReply({ version: f.server.records.get(EVAL_ID).version, duplicateMatches: [DUPLICATE], breachRequirement: breachRequirementOf(draft) }),
      actionResponders: { submit: [(request) => replyError(409, 'STALE_VERSION', 'EV-1034 changed while you were working.', { latest: gone, baseVersion: request.body?.baseVersion ?? null })] },
    });
    await openReview(form);
    await form.user.type(ackReason(), ACK_REASON);
    await fillBreach(form);
    await form.replaceRecord(gone);
    expect(hashQuery().get('step'), 'the live delete leaves the step in place').toBe('review');

    await submit(form);

    expect(hashQuery().has('step'), 'the step closed').toBe(false);
    expect(scoreMode()).not.toBeNull();
    expect(bodyText()).toMatch(NO_LONGER);
    const block = preservedBlock();
    expect(block?.textContent).toContain(`Reason for submitting anyway: ${ACK_REASON}`);
    expect(block?.textContent).toContain(`Explanation: ${EXPLANATION}`);
    // The form's typed text first, then the step's.
    expect(block?.textContent).toContain(`MRN: ${MRN}`);
    expect(block.textContent.indexOf(`MRN: ${MRN}`)).toBeLessThan(block.textContent.indexOf('Reason for submitting anyway:'));
    expect(screen.queryByRole('button', { name: /^Apply$/ }), 'nothing to merge into').toBeNull();

    await dismissPreserved(form);
    expect(scoringFormRoot(), 'the page left score mode').toBeNull();
    expect(mainRegion().textContent).toContain('Deleted by');
  });

  // @spec UI-SCORE-SUBMIT-016
  it('on 403 FORBIDDEN with a typed reason shows the reason below the record guard', async () => {
    await submitInto(replyError(403, 'FORBIDDEN', 'You do not have access to this evaluation.'));

    const main = document.getElementById('main-content');
    expect(main.textContent).toContain(GUARD_MESSAGE);
    expect(main.textContent).toContain(`Reason for submitting anyway: ${ACK_REASON}`);
  });

  // @spec UI-SCORE-SUBMIT-016
  it.each([
    ['403 FORBIDDEN', 403, 'FORBIDDEN', 'You do not have access to this evaluation.'],
    ['404 NOT_FOUND', 404, 'NOT_FOUND', 'Evaluation not found.'],
  ])('on %s puts the record guard in place on the same route', async (_name, status, code, message) => {
    const form = await submitInto(replyError(status, code, message));

    const main = document.getElementById('main-content');
    expect(main.textContent).toContain(GUARD_MESSAGE);
    expect(main.querySelector('[data-slot="scoring-workspace"]'), 'the guard replaces the scoring workspace').toBeNull();
    expect(window.location.hash.split('?')[0]).toBe(`#/evaluations/${EVAL_ID}`);
    expect(within(main).getByRole('button', { name: 'Copy request ID' })).toBeTruthy();
    expect(form.actions(EVAL_ID, 'submit')).toHaveLength(1);
  });

  // @spec UI-SCORE-SUBMIT-016
  it('on 401 UNAUTHENTICATED keeps the submit blocked, sends nothing meanwhile, and Retry after the same user signs in again resends it under the same key', async () => {
    const form = await submitInto(replyError(401, 'UNAUTHENTICATED', 'Your session has expired. Sign in again to continue.', { reason: 'expired' }), submitOk());
    form.fake.on('POST', '/api/auth/login', reply(200, form.authMe));

    expect(reauthDialog(), 'IAM asks to sign in again').not.toBeNull();
    await waitTwoMinutes();
    expect(form.actions(EVAL_ID, 'submit'), 'nothing resent while the session is expired').toHaveLength(1);

    const dialog = reauthDialog();
    fireEvent.change(within(dialog).getByLabelText('Password'), { target: { value: 'test-password' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Sign in' }));
    await settle(60);
    expect(reauthDialog()).toBeNull();
    await waitTwoMinutes();
    expect(form.actions(EVAL_ID, 'submit'), 'nothing resent until the user retries').toHaveLength(1);
    expect(ackReason()).toHaveValue(ACK_REASON);

    await form.user.click(screen.getByRole('button', { name: 'Retry' }));
    await settle(40);
    const [blocked, retried] = form.actions(EVAL_ID, 'submit');
    expect(retried, 'Retry sends the blocked submit again').toBeTruthy();
    expect(idempotencyKey(retried)).toBe(idempotencyKey(blocked));
    expect(retried.body).toEqual(blocked.body);
  });

  // @spec UI-SCORE-SUBMIT-016
  it('on 409 SESSION_USER_CHANGED shows no form and neither shows nor sends the typed reason', async () => {
    const lead = PEOPLE.qa_lead;
    const form = await submitInto(
      replyError(409, 'SESSION_USER_CHANGED', 'This browser is now signed in as someone else.', { sessionUser: { id: lead.id, name: lead.name, role: lead.role } }),
    );
    await settle(40);

    expect(bodyText()).toContain(`This browser is now signed in as ${lead.name}`);
    expect(scoringFormRoot(), 'no scoring form').toBeNull();
    expect(screen.queryByRole('button', { name: SUBMIT_LABEL, hidden: true }), 'no Submit').toBeNull();
    expect(document.body.textContent, 'the typed reason is not shown').not.toContain(ACK_REASON);
    await waitTwoMinutes();
    expect(form.actions(EVAL_ID, 'submit')).toHaveLength(1);
  });

  // @spec UI-SCORE-SUBMIT-016
  it.each([
    ['503 STORE_BUSY', 503, 'STORE_BUSY', 'The data store is busy. Try again in a moment.'],
    ['409 REQUEST_IN_PROGRESS', 409, 'REQUEST_IN_PROGRESS', 'This request is still being processed.'],
  ])('on %s offers Retry, which resends the same submit under the same key', async (_name, status, code, message) => {
    const form = await submitInto(replyError(status, code, message), submitOk());

    expect(bodyText()).toContain('Not submitted');
    expect(bodyText()).toContain(message);
    await waitTwoMinutes();
    expect(form.actions(EVAL_ID, 'submit'), 'never resent by itself').toHaveLength(1);

    await form.user.click(screen.getByRole('button', { name: 'Retry' }));
    await settle(40);
    const [first, retried] = form.actions(EVAL_ID, 'submit');
    expect(retried).toBeTruthy();
    expect(idempotencyKey(retried)).toBe(idempotencyKey(first));
    expect(retried.body).toEqual(first.body);
  });

  // @spec UI-SCORE-SUBMIT-016, UI-PAGE-ERR-001
  it.each([400, 502])('on an unlisted code under %i shows its message as written with the request ID, keeps the inputs and never resends', async (status) => {
    const message = 'An unlisted refusal from the server.';
    const form = await submitInto(replyError(status, 'UNLISTED_REFUSAL', message));

    expect(bodyText()).toContain(message);
    expect(bodyText()).toContain('req-unlisted-refusal');
    expect(hashQuery().get('step')).toBe('review');
    expect(ackReason()).toHaveValue(ACK_REASON);
    await waitTwoMinutes();
    expect(form.actions(EVAL_ID, 'submit')).toHaveLength(1);
  });
});
