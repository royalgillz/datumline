// App-level tests for the scoring form's pre-submission review step (build
// slice 4, sub-slice 4c, area C1): src/scoring/ReviewStep.jsx shown at
// `?step=review` in place of the form (decisions-4 G84: same form, no
// remount). Covered here: entering the step (the pre-save of a dirty form and
// its failure, submitPreview with `{ evaluationId }` or `{ programCode,
// contentPatch }`, a failed preview, the pushed history entry, Back and Back
// to editing), reload and deep links, the read-only step, the Summary,
// Blocking issues with Fix, Possible duplicates with the acknowledgement
// reason, the Overdue section with the breach fields (G85, BreachFields.jsx
// from area C2), the Submit gate and the reasons listed beside it, the
// refresh after a record change, the configuration-changed statement, the
// `actionRequirements` re-runs every 30 seconds, on focus and at the
// deadline (useActionRequirements.js from area C2), the confirmed send and
// a rejected confirmation shown in place.
//
// Staged under tests/_pending/unit/scoring/; the 4c pre-flight moves it to
// tests/unit/scoring/, so the imports below are relative to that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/scoring-form/scoring-form-design.md (Pre-Submission
// Review: entering the step, reload and deep links, the section table, the
// Submit gate, the deadline while the step is open, Submit and its response
// table; Validation and Errors: `fieldIdForPath`), the evaluation-workflow
// design (Pre-submission review: the submitPreview request and response;
// Duplicate-evaluation warning), the SLA design (Action requirements and
// client time) and the evaluation-page design (Results, Errors, and
// Conflicts: the message as written and the request ID offered for copy).
//
// EVAL-PREVIEW-012: the drift shown for a never-submitted draft is covered
// here; the skip clause for an evaluation that has a configSnapshot needs the
// scoring form hosting a returned evaluation (rework mode, sub-slice 5b) and
// is covered in tests/unit/scoring/rework-review-step.test.jsx.
//
// DOM contract the tests rely on (shared with the 4c e2e scenario):
//   - the review step root is the element with `data-slot="review-step"`;
//     while it is shown the scoring form root (tests/unit/helpers/
//     scoring-fixtures.js scoringFormRoot) is absent or inside a `hidden`
//     element;
//   - its sections are headed (h2 or h3) "Summary", "Blocking issues",
//     "Possible duplicates" and "Overdue"; a section is the heading's
//     `section` (or, failing that, its parent);
//   - each blocking issue is a list item holding the message and a "Fix"
//     button or link;
//   - the Possible duplicates section holds exactly one textbox, the
//     acknowledgement reason `Textarea`;
//   - the Overdue section's breach fields are the controls labelled
//     /category/i (a Select or Combobox), /explanation/i and /other reason/i;
//   - the actions are the buttons "Back to editing" and "Submit for QA Lead
//     review"; a button counts as disabled when it has `disabled` or
//     `aria-disabled="true"`; the reasons listed beside a disabled Submit are
//     in its parent or grandparent element or referenced by its
//     `aria-describedby`.
//
// The App is the black box (tests/unit/helpers/scoring-fixtures.js
// openScoringForm), fake timers at START_ISO (Thursday 2026-10-08 12:00 EDT,
// 16:00Z). SLA's `actionRequirements` is wrapped in a spy that calls the real
// function, and the tab's EventSource double is captured so a test can send a
// heartbeat with a server time ahead of the browser clock. renderApp resets
// the module registry, so each holder keeps the instance the App imported.
//
// Vitest project 'ui' (jsdom). Test data only: every name, MRN and ID is
// fictional.

import { act, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { formatMrn, formatScore } from '../../../src/ui/format.js';
import { CLASSIFICATION_LABELS, STAGE_LABELS, STATUS_LABELS } from '../../../src/ui/labels.js';
import { advance, deferred, reply, replyError, STORE_EPOCH } from '../../helpers/server/boot-fake-api.js';
import { ALL_NA_MESSAGE, selectedFlag, validContent } from '../../helpers/server/eval-domain-fixtures.js';
import { eventSourceTarget, heartbeatEvent } from '../../helpers/ui/fake-event-source.js';
import { activeAttemptOf, DIRECTORY, mainRegion, stubClipboard, storedAttempt } from '../../helpers/ui/evaluation-projections.js';
import {
  chooseOption,
  closeScoringForm,
  COPY,
  DRAFT_CONFIG_REVISION,
  draftConfig,
  ENCOUNTER_LOCAL,
  EVAL_ID,
  fieldControl,
  NEW_FORM_HASH,
  neverSubmittedDraft,
  openScoringForm,
  PEOPLE,
  rate,
  ratingGroup,
  scorePanel,
  scoringFormRoot,
  setEncounter,
  settle,
  START_ISO,
  typeInto,
} from '../helpers/scoring-fixtures.js';

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit: renderApp
// re-imports the App after vi.resetModules, which then reuses the transformed modules.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

// SLA's shared function, wrapped so the tests can see each client run.
const slaSpy = vi.hoisted(() => ({ current: null }));
vi.mock('../../../src/domain/sla.js', async (importOriginal) => {
  const actual = await importOriginal();
  const spy = vi.fn(actual.actionRequirements);
  slaSpy.current = spy;
  return { ...actual, actionRequirements: spy };
});

// The tab's EventSource double, so a test can send a heartbeat.
const liveSources = vi.hoisted(() => ({ current: null }));
vi.mock('../../helpers/ui/fake-event-source.js', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    createFakeEventSources: () => {
      liveSources.current = actual.createFakeEventSources();
      return liveSources.current;
    },
  };
});

let clipboard = null;

afterEach(() => {
  clipboard?.restore();
  clipboard = null;
  vi.restoreAllMocks();
  closeScoringForm();
  liveSources.current = null;
});

const PREVIEW_PATH = '/api/evaluations/queries/submitPreview';
const STEP_REVIEW = /[?&]step=review\b/;
const MRN_MASKED = '•••• 7781';
const PREVIEW_MRN_MASKED = '•••• 0315';
const LAST_SAVED_NOTICE = 'Showing the review of your last saved draft.';
const OVERDUE_NOTICE = 'This stage is now overdue. Breach documentation is required.';
const REFRESHED_NOTICE = `The review was refreshed because ${EVAL_ID} changed.`;
const ACK_REASON = 'Second audit of the same call for calibration.';
const EXPLANATION = 'The queue was over capacity all morning.';
const OTHER_REASON = 'Team training took the whole afternoon.';

/** The program's active breach categories in order, as `breachRequirement.categories` carries them. */
const CATEGORIES = Object.freeze([
  Object.freeze({ id: 'BRC-01JA4M3Z8K0000000000000001', label: 'Workload', order: 1, kind: 'standard' }),
  Object.freeze({ id: 'BRC-01JA4M3Z8K0000000000000002', label: 'Awaiting information', order: 2, kind: 'standard' }),
  Object.freeze({ id: 'BRC-01JA4M3Z8K0000000000000004', label: 'Other', order: 4, kind: 'other' }),
]);

const MATCH_OPEN = Object.freeze({ id: 'EV-1020', status: 'submitted', mrnMasked: MRN_MASKED, qasNameSnapshot: 'Test QAS Two', canOpen: true });
const MATCH_HIDDEN = Object.freeze({ id: 'EV-0987', status: 'closed', mrnMasked: MRN_MASKED, qasNameSnapshot: 'Former Test QAS', canOpen: false });
const MATCH_NEW = Object.freeze({ id: 'EV-1077', status: 'draft', mrnMasked: MRN_MASKED, qasNameSnapshot: 'Test QAS Three', canOpen: false });

// ---------------------------------------------------------------------------
// Records and previews

/** A clean draft that passes every submission rule; its QAS Submission deadline is 22:00Z, six hours ahead. */
function cleanDraft(overrides = {}) {
  return neverSubmittedDraft({ content: validContent(), ...overrides });
}

/** A clean draft whose open QAS Submission attempt has its deadline at `deadlineIso`. */
function draftWithDeadline(deadlineIso, startedAtIso = '2026-10-07T13:00:00.000Z') {
  const stored = storedAttempt({
    n: 1,
    stageType: 'qas_submission',
    owner: PEOPLE.qas,
    startedAtIso,
    dueSoonAtIso: startedAtIso,
    deadlineIso,
    followUpAtIso: new Date(Date.parse(deadlineIso) + 24 * 3600_000).toISOString(),
  });
  return cleanDraft({ slaAttempts: [stored], activeAttempt: activeAttemptOf(stored) });
}

/** Overdue since 2026-10-07 22:00Z (Wednesday 18:00 EDT). */
const OVERDUE_DEADLINE_ISO = '2026-10-07T22:00:00.000Z';

function breachRequirementFor(record, deadlineIso = OVERDUE_DEADLINE_ISO) {
  return { attemptId: record.slaAttempts[0].id, stageType: 'qas_submission', deadlineIso, categories: CATEGORIES.map((c) => ({ ...c })) };
}

/** submitPreview's `data` for `record` (or an uncreated form's `content`), with `overrides`. */
function previewOf(record, overrides = {}) {
  const content = record?.content ?? {};
  const fields = overrides.fields ?? {};
  return {
    evaluationId: record?.id ?? null,
    version: record?.version ?? null,
    header: {
      programCode: 'HAVEN',
      careNavigatorId: content.careNavigatorId ?? null,
      careNavigatorNameSnapshot: content.careNavigatorNameSnapshot ?? null,
      mrnMasked: content.mrn ? MRN_MASKED : null,
      encounterTypeNameSnapshot: content.encounterTypeNameSnapshot ?? null,
      encounterLocal: content.encounterLocal ?? null,
      timezone: content.timezone ?? 'America/New_York',
      sourceReference: content.sourceReference ?? null,
    },
    completion: { rated: 3, total: 3 },
    score: 94,
    scoreClassification: 'meets_standard',
    effectiveSeverity: 'meets_standard',
    flags: [],
    fields,
    duplicateMatches: [],
    breachRequirement: null,
    attempt: null,
    configRevision: DRAFT_CONFIG_REVISION,
    rework: null,
    canSubmit: Object.keys(fields).length === 0,
    ...overrides,
  };
}

/**
 * Open the App at `hash` (default the draft's page) with a submitPreview
 * that answers `state.preview` (overrides of previewOf for the server's
 * current record, or a function of the request). `state.hold`, when set,
 * answers the next preview instead (a deferred, for example).
 */
async function openDraft({ record = cleanDraft(), preview = {}, hash, records, ...options } = {}) {
  const state = { app: null, preview, hold: null };
  const previewResponder = (request) => {
    if (state.hold) {
      const held = state.hold;
      state.hold = null;
      return held;
    }
    if (typeof state.preview === 'function') return state.preview(request, state);
    state.lastPreview = previewBody(state, request);
    return reply(200, { data: state.lastPreview, meta: { storeEpoch: STORE_EPOCH, storeRev: state.app?.server.storeRev ?? 42 } });
  };
  state.app = await openScoringForm({
    hash: hash ?? `#/evaluations/${record.id}`,
    records: records ?? [record],
    previewResponder,
    ...options,
  });
  return state;
}

function previewBody(state, request) {
  const id = request.body?.evaluationId ?? null;
  const current = id ? state.app?.server.records.get(id) : { id: null, version: null, content: request.body?.contentPatch ?? {} };
  return previewOf(current, state.preview);
}

/** The answer of a held preview, for the server's current record. */
function previewReply(state, id = EVAL_ID) {
  return reply(200, { data: previewOf(state.app.server.records.get(id), state.preview), meta: { storeEpoch: STORE_EPOCH, storeRev: state.app.server.storeRev } });
}

/**
 * A form not yet created that passes the client validation, so Review and submit enters the step
 * (scoring-form design, Pre-Submission Review, Entering the step item 1; UI-SCORE-REVIEW-001, 032): every
 * Call details field and every rubric. Its valid encounter queues the start save, which the open answers
 * with a final failure (NEW_FORM_START_SAVE_FAILS), so the form is still not created at review.
 */
async function fillNewForm(app, mrn = 'TST-0099-4410') {
  await chooseOption(app.user, fieldControl('Care Navigator'), 'Test Navigator One');
  await typeInto(app.user, 'MRN', mrn);
  await chooseOption(app.user, fieldControl('Encounter type'), 'Outbound follow-up');
  await rate(app.user, 'L1', 5);
  await rate(app.user, 'L2', 5);
  await rate(app.user, 'L3', 4);
  await setEncounter(ENCOUNTER_LOCAL);
  await settle(40);
  expect(app.creates(), 'the start save was sent and failed').toHaveLength(1);
}

const NEW_FORM_START_SAVE_FAILS = Object.freeze({ createResponders: [replyError(500, 'INTERNAL_ERROR', 'Something went wrong on the server.')] });

// ---------------------------------------------------------------------------
// Requests

function previewsSince(app, from = 0) {
  return app.fake.requests.slice(from).filter((r) => r.method === 'POST' && r.path === PREVIEW_PATH);
}

function indexOfRequest(app, predicate) {
  return app.fake.requests.findIndex(predicate);
}

// ---------------------------------------------------------------------------
// DOM readers

function norm(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

function reviewStep() {
  return document.querySelector('[data-slot="review-step"]');
}

function formShown() {
  const root = scoringFormRoot();
  return Boolean(root) && !root.closest('[hidden]');
}

function reviewSection(name, root = reviewStep()) {
  if (!root) return null;
  const heading = [...root.querySelectorAll('h2, h3')].find((h) => norm(h.textContent) === name);
  if (!heading) return null;
  const section = heading.closest('section');
  return section && section !== root ? section : heading.parentElement;
}

function isDisabled(el) {
  return Boolean(el?.disabled) || el?.getAttribute('aria-disabled') === 'true';
}

function submitButton() {
  return within(reviewStep()).getByRole('button', { name: /Submit for QA Lead review/ });
}

/** The text beside Submit: its parent and grandparent, and what aria-describedby references. */
function besideSubmit() {
  const button = submitButton();
  const described = (button.getAttribute('aria-describedby') ?? '')
    .split(/\s+/)
    .filter(Boolean)
    .map((id) => document.getElementById(id)?.textContent ?? '')
    .join(' ');
  const around = button.parentElement?.parentElement ?? button.parentElement;
  return norm(`${described} ${around?.textContent ?? ''}`.replace(button.textContent, ' '));
}

/** The entries of the list Submit's aria-describedby names, one string per reason. */
function describedReasons() {
  const ids = (submitButton().getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean);
  return ids.flatMap((id) => {
    const el = document.getElementById(id);
    if (!el) return [];
    const items = el.querySelectorAll('li');
    return items.length > 0 ? [...items].map((li) => norm(li.textContent)) : [norm(el.textContent)];
  });
}

function overallComment() {
  return screen.getByRole('textbox', { name: COPY.overallComment });
}

function ackReason() {
  return within(reviewSection('Possible duplicates')).getByRole('textbox');
}

function breachControl(label) {
  const section = reviewSection('Overdue');
  return section ? within(section).queryAllByLabelText(label)[0] ?? null : null;
}

function hashHasStep() {
  return STEP_REVIEW.test(window.location.hash);
}

/** The editable controls inside `root`: form controls and contenteditable elements. */
function editableControls(root) {
  return [...root.querySelectorAll('input, textarea, select, [contenteditable="true"], [role="textbox"], [role="combobox"], [role="radio"], [role="checkbox"], [role="spinbutton"], [role="slider"], [role="switch"]')].filter(
    (el) => el.getAttribute('type') !== 'hidden' && !el.closest('[aria-hidden="true"]') && !el.disabled && el.getAttribute('aria-disabled') !== 'true' && el.getAttribute('aria-readonly') !== 'true' && !el.readOnly,
  );
}

// ---------------------------------------------------------------------------
// Actions

async function clickReview(app) {
  await app.user.click(within(scorePanel()).getByRole('button', { name: 'Review and submit' }));
  await settle(60);
}

async function typeText(app, control, text) {
  await app.user.type(control, text);
  await settle(10);
}

async function fillBreach(app, categoryLabel, explanation, otherReason) {
  await chooseOption(app.user, breachControl(/category/i), categoryLabel);
  await typeText(app, breachControl(/explanation/i), explanation);
  if (otherReason !== undefined) await typeText(app, breachControl(/other reason/i), otherReason);
}

/** The client runs of actionRequirements for `submit` since the last mockClear. */
function submitRuns() {
  return (slaSpy.current?.mock.calls ?? []).filter((args) => args[1] === 'submit');
}

// ---------------------------------------------------------------------------

describe('entering the review step', () => {
  // @spec UI-SCORE-REVIEW-001, UI-SCORE-REVIEW-005, UI-SCORE-REVIEW-007, EVAL-PREVIEW-001
  it('previews the saved version with { evaluationId } only, before any submit, then shows the step in place of the form as a new history entry', async () => {
    const { app } = await openDraft();
    expect(formShown()).toBe(true);
    const historyBefore = window.history.length;
    const from = app.fake.requests.length;

    await clickReview(app);

    const previews = previewsSince(app, from);
    expect(previews).toHaveLength(1);
    expect(previews[0].body).toEqual({ evaluationId: EVAL_ID });
    expect(previews[0].body).not.toHaveProperty('activeSeconds');
    // A clean form needs no save first, and nothing is submitted by entering the step.
    expect(app.actions(EVAL_ID, 'update')).toEqual([]);
    expect(app.actions(EVAL_ID, 'submit')).toEqual([]);

    expect(window.location.hash.startsWith(`#/evaluations/${EVAL_ID}`)).toBe(true);
    expect(hashHasStep()).toBe(true);
    expect(window.history.length, 'the step is pushed, not replaced').toBe(historyBefore + 1);
    expect(reviewStep()).not.toBeNull();
    expect(formShown(), 'the step is shown in place of the form').toBe(false);
    // The preview is in memory: no last-saved notice.
    expect(norm(reviewStep().textContent)).not.toContain(LAST_SAVED_NOTICE);
  });

  // @spec UI-SCORE-REVIEW-003, UI-SCORE-REVIEW-005
  it('saves a dirty form first and previews only after that save succeeded', async () => {
    const { app } = await openDraft();
    const text = 'Navigator closed the call with a clear summary.';
    await typeText(app, overallComment(), text);
    const from = app.fake.requests.length;

    await clickReview(app);

    const updateAt = indexOfRequest(app, (r, i) => i >= from && r.method === 'POST' && r.path === `/api/evaluations/${EVAL_ID}/actions/update`);
    const previewAt = indexOfRequest(app, (r, i) => i >= from && r.method === 'POST' && r.path === PREVIEW_PATH);
    expect(updateAt).toBeGreaterThanOrEqual(0);
    expect(app.fake.requests[updateAt].body.content.overallComment).toBe(text);
    expect(previewAt, 'the preview runs after the save').toBeGreaterThan(updateAt);
    expect(app.fake.requests[previewAt].body).toEqual({ evaluationId: EVAL_ID });
    expect(hashHasStep()).toBe(true);
    expect(reviewStep()).not.toBeNull();
  });

  // @spec UI-SCORE-REVIEW-004
  it('stays on the form with the error shown when the save before the step fails', async () => {
    const message = 'The change could not be saved. Nothing was changed.';
    const { app } = await openDraft({ actionResponders: { update: [replyError(500, 'INTERNAL_ERROR', message, { requestId: 'req-presave-failed' })] } });
    const text = 'Navigator closed the call with a clear summary.';
    await typeText(app, overallComment(), text);
    const from = app.fake.requests.length;

    await clickReview(app);

    expect(app.actions(EVAL_ID, 'update')).toHaveLength(1);
    expect(previewsSince(app, from), 'no preview after a failed save').toEqual([]);
    expect(hashHasStep()).toBe(false);
    expect(reviewStep()).toBeNull();
    expect(formShown()).toBe(true);
    expect(norm(mainRegion().textContent)).toContain(message);
    expect(overallComment()).toHaveValue(text);
  });

  // @spec UI-SCORE-REVIEW-006, UI-SCORE-REVIEW-001
  it('previews a form not yet created with { programCode, contentPatch } holding the whole content, and creates nothing', async () => {
    const { app } = await openDraft({ hash: NEW_FORM_HASH, records: [], preview: { fields: { 'content.encounterLocal': 'Enter the encounter date and time.' } }, ...NEW_FORM_START_SAVE_FAILS });
    const mrn = 'TST-0099-4410';
    await fillNewForm(app, mrn);
    const comment = 'Navigator confirmed the follow-up booking.';
    await typeText(app, overallComment(), comment);
    const from = app.fake.requests.length;
    const createsBefore = app.creates().length;

    await clickReview(app);

    const previews = previewsSince(app, from);
    expect(previews).toHaveLength(1);
    const { body } = previews[0];
    expect(body.programCode).toBe('HAVEN');
    expect(body).not.toHaveProperty('evaluationId');
    expect(body).not.toHaveProperty('activeSeconds');
    expect(body.contentPatch.mrn).toBe(mrn);
    expect(body.contentPatch.results.L1.rating).toBe(5);
    expect(body.contentPatch.overallComment).toBe(comment);
    expect(app.creates(), 'the preview writes nothing').toHaveLength(createsBefore);
    expect(hashHasStep()).toBe(true);
    expect(reviewStep()).not.toBeNull();
  });

  // @spec UI-SCORE-REVIEW-029
  it('stays on the form when submitPreview fails, with the message as written and the request ID offered for copy', async () => {
    const message = 'The review could not be prepared. Try again in a moment.';
    const { app } = await openDraft({ preview: () => replyError(500, 'INTERNAL_ERROR', message, { requestId: 'req-preview-failed' }) });
    clipboard = stubClipboard();

    await clickReview(app);

    expect(hashHasStep()).toBe(false);
    expect(reviewStep()).toBeNull();
    expect(formShown()).toBe(true);
    expect(norm(document.body.textContent)).toContain(message);
    await app.user.click(within(document.body).getAllByRole('button', { name: /Copy request ID/ })[0]);
    await settle(10);
    expect(clipboard.writeText).toHaveBeenCalledWith('req-preview-failed');
    expect(app.actions(EVAL_ID, 'submit')).toEqual([]);
  });
});

describe('leaving the step, reload and deep links', () => {
  // @spec UI-SCORE-REVIEW-024, UI-SCORE-REVIEW-008
  it('Back to editing returns to the form with everything kept', async () => {
    const { app } = await openDraft();
    const text = 'Navigator closed the call with a clear summary.';
    await typeText(app, overallComment(), text);
    await clickReview(app);
    expect(reviewStep()).not.toBeNull();

    await app.user.click(within(reviewStep()).getByRole('button', { name: 'Back to editing' }));
    await settle(40);

    expect(hashHasStep()).toBe(false);
    expect(reviewStep()).toBeNull();
    expect(formShown()).toBe(true);
    expect(overallComment()).toHaveValue(text);
    expect(fieldControl('MRN')).toHaveValue(validContent().mrn);
    expect(within(ratingGroup('L1')).getByRole('radio', { name: /^5/ })).toBeChecked();
  });

  // @spec UI-SCORE-REVIEW-008
  it('the browser Back returns to the form with all form content kept', async () => {
    const { app } = await openDraft();
    const text = 'Navigator closed the call with a clear summary.';
    await typeText(app, overallComment(), text);
    await clickReview(app);
    expect(hashHasStep()).toBe(true);

    await act(async () => {
      window.history.back();
    });
    await advance(10);
    await settle(40);

    expect(hashHasStep()).toBe(false);
    expect(reviewStep()).toBeNull();
    expect(formShown()).toBe(true);
    expect(overallComment()).toHaveValue(text);
    expect(within(ratingGroup('L3')).getByRole('radio', { name: /^4/ })).toBeChecked();
  });

  // @spec UI-SCORE-REVIEW-009, UI-SCORE-REVIEW-010
  it('loading #/evaluations/{id}?step=review reads the record, previews its saved version and says it shows the last saved draft', async () => {
    const { app } = await openDraft({ hash: `#/evaluations/${EVAL_ID}?step=review` });
    await advance(100);
    await settle(20);

    expect(app.fake.requestsTo('GET', `/api/evaluations/${EVAL_ID}`).length).toBeGreaterThan(0);
    const previews = previewsSince(app);
    expect(previews.some((r) => r.body?.evaluationId === EVAL_ID && !('contentPatch' in (r.body ?? {})))).toBe(true);
    expect(reviewStep()).not.toBeNull();
    expect(norm(reviewStep().textContent)).toContain(LAST_SAVED_NOTICE);
  });

  // @spec UI-SCORE-REVIEW-011
  it('loading #/evaluations/new?step=review drops the step and opens an empty new form', async () => {
    const { app } = await openDraft({ hash: `${NEW_FORM_HASH}?step=review`, records: [] });
    await advance(100);
    await settle(20);

    expect(window.location.hash).toBe(NEW_FORM_HASH);
    expect(reviewStep()).toBeNull();
    expect(formShown()).toBe(true);
    expect(screen.getAllByRole('heading', { level: 1 }).map((h) => norm(h.textContent))).toContain(COPY.newHeading);
    expect(fieldControl('MRN')).toHaveValue('');
    expect(previewsSince(app)).toEqual([]);
  });
});

describe('the step is read-only', () => {
  // @spec UI-SCORE-REVIEW-002, EVAL-PREVIEW-011
  it('offers no editable copy of the evaluation: the only inputs are the acknowledgement reason and the breach fields', async () => {
    const record = draftWithDeadline(OVERDUE_DEADLINE_ISO);
    const { app } = await openDraft({ record, preview: { duplicateMatches: [MATCH_OPEN], breachRequirement: breachRequirementFor(record) } });
    await clickReview(app);
    // The Other category shows every breach input the step can collect.
    await chooseOption(app.user, breachControl(/category/i), 'Other');

    const allowed = [ackReason(), breachControl(/category/i), breachControl(/explanation/i), breachControl(/other reason/i)];
    expect(allowed.every(Boolean)).toBe(true);
    const editable = editableControls(reviewStep());
    const unexpected = editable.filter((el) => !allowed.some((a) => a === el || a.contains(el) || el.contains(a)));
    expect(unexpected.map((el) => el.outerHTML.slice(0, 120))).toEqual([]);
    // No rating, flag or overall comment control inside the step.
    expect(within(reviewStep()).queryAllByRole('radiogroup', { name: /^Rating for / })).toEqual([]);
    expect(within(reviewStep()).queryAllByRole('textbox', { name: COPY.overallComment })).toEqual([]);
  });

  // The slash picker is offered in rubric and flag comments only (scoring-form design, Snippets in
  // Comment Fields; Decisions row "Snippet fields").
  // @spec UI-SCORE-SNIP-002
  it("offers no slash picker in the step's text inputs, where / types a slash", async () => {
    const record = draftWithDeadline(OVERDUE_DEADLINE_ISO);
    const { app } = await openDraft({ record, preview: { duplicateMatches: [MATCH_OPEN], breachRequirement: breachRequirementFor(record) } });
    await clickReview(app);
    await chooseOption(app.user, breachControl(/category/i), 'Other');

    const typed = 'Caller hung up / no answer';
    for (const [name, field] of [
      ['acknowledgement reason', ackReason()],
      ['breach explanation', breachControl(/explanation/i)],
      ['other reason', breachControl(/other reason/i)],
    ]) {
      expect(field, `the ${name} is shown`).not.toBeNull();
      expect(field.getAttribute('aria-autocomplete'), name).not.toBe('list');
      await typeText(app, field, typed);
      expect(screen.queryByRole('listbox', { name: 'Snippets' }), `no picker in the ${name}`).toBeNull();
      expect(field.value).toBe(typed);
    }
  });
});

describe('Summary', () => {
  // @spec UI-SCORE-REVIEW-012, UI-SCORE-REVIEW-013
  it('is built from the preview header, completion, score, classification, effective severity and flags, with the MRN as the preview sent it', async () => {
    const flags = [{ code: 'RF-04', kind: 'red_flag', severity: 'high', nameSnapshot: 'Follow-up not booked' }];
    // The preview's masked MRN ends in other digits than the form's full MRN (TST-0042-7781), so a step that
    // re-masked the form's MRN would show "MRN ending 7781" instead of what the preview sent.
    const record = cleanDraft();
    const { app } = await openDraft({
      record,
      preview: {
        completion: { rated: 3, total: 3 },
        score: 94,
        scoreClassification: 'meets_standard',
        effectiveSeverity: 'high',
        flags,
        header: { ...previewOf(record).header, mrnMasked: PREVIEW_MRN_MASKED },
      },
    });
    await clickReview(app);

    const summary = reviewSection('Summary');
    expect(summary).not.toBeNull();
    const text = norm(summary.textContent);
    expect(text).toContain('Test Navigator One');
    expect(text).toContain('Outbound follow-up');
    expect(text).toContain(formatMrn({ mrnMasked: PREVIEW_MRN_MASKED }));
    expect(text).toContain('MRN ending 0315');
    expect(text).not.toContain('MRN ending 7781');
    expect(text).toContain(formatScore(94));
    expect(text).toMatch(/3\s*(of|\/)\s*3/);
    expect(text).toContain(CLASSIFICATION_LABELS.meets_standard);
    expect(text).toContain(CLASSIFICATION_LABELS.high);
    expect(text).toContain('RF-04');
    expect(text).toContain('Follow-up not booked');
    // The form holds the full MRN; the step neither unmasks nor re-masks what the preview sent.
    expect(norm(reviewStep().textContent)).not.toContain(validContent().mrn);
  });
});

describe('Blocking issues', () => {
  const FIELDS = Object.freeze({
    'content.overallComment': 'Add an overall comment of at least 10 characters.',
    'content.results.L3.evidenceTimestamp': 'Add the evidence timestamp for L3.',
  });

  // @spec UI-SCORE-REVIEW-014, UI-SCORE-REVIEW-025, UI-SCORE-REVIEW-028, EVAL-PREVIEW-018
  it('lists every entry of the preview fields and keeps Submit disabled while canSubmit is false, with the reason beside it', async () => {
    const { app } = await openDraft({ preview: { fields: { ...FIELDS } } });
    await clickReview(app);

    const section = reviewSection('Blocking issues');
    expect(section).not.toBeNull();
    for (const message of Object.values(FIELDS)) expect(norm(section.textContent)).toContain(message);
    expect(within(section).getAllByRole('listitem')).toHaveLength(2);
    expect(isDisabled(submitButton())).toBe(true);
    expect(describedReasons()).toEqual([expect.stringMatching(/blocking issues/i)]);
    expect(besideSubmit()).toMatch(/blocking issues/i);
  });

  // @spec UI-SCORE-REVIEW-033
  it('labels each blocking issue with its field words, and an entry with no known field with its message alone', async () => {
    const rate = 'Rate this rubric from 1 to 5 or N/A.';
    const { app } = await openDraft({
      preview: { fields: { 'content.results.L2.rating': rate, 'content.results.L3.rating': rate, 'content.unknownThing': 'Something else.' } },
    });
    await clickReview(app);

    const texts = within(reviewSection('Blocking issues'))
      .getAllByRole('listitem')
      .map((li) => norm(li.textContent).replace(/\s*Fix$/, ''));
    expect(texts).toEqual([`L2 rating: ${rate}`, `L3 rating: ${rate}`, 'Something else.']);
  });

  // @spec UI-SCORE-REVIEW-028
  it('lists every reason beside the disabled Submit: the blocking issues, the acknowledgement reason and the breach documentation', async () => {
    const record = draftWithDeadline(OVERDUE_DEADLINE_ISO);
    const { app } = await openDraft({
      record,
      preview: { fields: { ...FIELDS }, duplicateMatches: [MATCH_OPEN], breachRequirement: breachRequirementFor(record) },
    });
    await clickReview(app);

    expect(isDisabled(submitButton())).toBe(true);
    const reasons = describedReasons();
    expect(reasons).toHaveLength(3);
    expect(reasons[0]).toMatch(/blocking issues/i);
    expect(reasons[1]).toMatch(/reason/i);
    expect(reasons[1]).toMatch(/duplicate/i);
    expect(reasons[2]).toMatch(/breach/i);
  });

  // @spec UI-SCORE-VALID-010
  it('Fix on a content.results issue returns to the form with focus on the first rubric rating', async () => {
    const { app } = await openDraft({ preview: { fields: { 'content.results': ALL_NA_MESSAGE } } });
    await clickReview(app);

    const item = within(reviewSection('Blocking issues'))
      .getAllByRole('listitem')
      .find((li) => norm(li.textContent).includes(ALL_NA_MESSAGE));
    expect(item).toBeDefined();
    const fix = within(item).queryAllByRole('button', { name: /Fix/ })[0] ?? within(item).getAllByRole('link', { name: /Fix/ })[0];
    await app.user.click(fix);
    await settle(40);

    expect(hashHasStep()).toBe(false);
    expect(formShown()).toBe(true);
    const firstRubric = ratingGroup('L1');
    expect(firstRubric.contains(document.activeElement), 'focus inside the L1 rating group').toBe(true);
  });

  // @spec UI-SCORE-REVIEW-015
  it('Fix returns to the form with focus on that issue field', async () => {
    const { app } = await openDraft({ preview: { fields: { ...FIELDS } } });
    await clickReview(app);

    const item = within(reviewSection('Blocking issues'))
      .getAllByRole('listitem')
      .find((li) => norm(li.textContent).includes(FIELDS['content.overallComment']));
    const fix = within(item).queryAllByRole('button', { name: /Fix/ })[0] ?? within(item).getAllByRole('link', { name: /Fix/ })[0];
    await app.user.click(fix);
    await settle(40);

    expect(hashHasStep()).toBe(false);
    expect(formShown()).toBe(true);
    expect(document.activeElement).toBe(overallComment());
  });
});

describe('static placeholders', () => {
  /** Text controls under `root` that show a static placeholder: a dropdown's "Choose ..." prompt is the one allowed. */
  function staticPlaceholders(root) {
    return [...root.querySelectorAll('input[placeholder], textarea[placeholder]')].filter((el) => {
      const text = el.getAttribute('placeholder') ?? '';
      if (text === '') return false;
      const dropdownPrompt = el.getAttribute('role') === 'combobox' && /^Choose /.test(text);
      const naJustification = /N\/A justification/i.test([...(el.labels ?? [])].map((l) => l.textContent).join(' '));
      return !dropdownPrompt && !naJustification;
    });
  }

  // @spec UI-DS-FORM-030
  it('shows no static placeholder in the overall comment, the flag fields or the step inputs; only a dropdown prompt names an action', async () => {
    const base = draftWithDeadline(OVERDUE_DEADLINE_ISO);
    const record = { ...base, content: validContent({ overallComment: 'Polite call; the follow-up was never booked.', flags: { 'RF-04': selectedFlag('RF-04', { evidenceTimestamp: '02:40', comment: 'Follow-up was not booked before the call ended.' }) } }) };
    const { app } = await openDraft({ record, preview: { duplicateMatches: [MATCH_OPEN], breachRequirement: breachRequirementFor(record) } });

    const form = scoringFormRoot();
    expect(overallComment().hasAttribute('placeholder') ? overallComment().getAttribute('placeholder') : '').toBe('');
    expect(form.querySelectorAll('textarea').length, 'the overall comment and the flag comment are shown').toBeGreaterThanOrEqual(2);
    expect(staticPlaceholders(form).map((el) => el.getAttribute('placeholder'))).toEqual([]);

    await clickReview(app);
    expect(reviewStep()).not.toBeNull();
    await chooseOption(app.user, breachControl(/category/i), 'Other');
    const step = reviewStep();
    expect(ackReason()).not.toBeNull();
    expect(breachControl(/explanation/i)).not.toBeNull();
    expect(breachControl(/other reason/i)).not.toBeNull();
    expect(staticPlaceholders(step).map((el) => el.getAttribute('placeholder'))).toEqual([]);
  });
});

describe('Possible duplicates', () => {
  // @spec UI-SCORE-REVIEW-016
  it('lists each match with its ID (a new-tab link only when canOpen), status, masked MRN and QAS', async () => {
    const { app } = await openDraft({ preview: { duplicateMatches: [MATCH_OPEN, MATCH_HIDDEN] } });
    await clickReview(app);

    const section = reviewSection('Possible duplicates');
    expect(section).not.toBeNull();
    const text = norm(section.textContent);

    const link = within(section).getByRole('link', { name: MATCH_OPEN.id });
    expect(link).toHaveAttribute('target', '_blank');
    expect(link.getAttribute('href')).toMatch(new RegExp(`#/evaluations/${MATCH_OPEN.id}$`));
    expect(within(section).queryAllByRole('link', { name: MATCH_HIDDEN.id }), 'no link when canOpen is false').toEqual([]);
    expect(text).toContain(MATCH_HIDDEN.id);

    const statusOf = (key) => new RegExp(`${STATUS_LABELS[key].long}|${STATUS_LABELS[key].short}`);
    expect(text).toMatch(statusOf('submitted'));
    expect(text).toMatch(statusOf('closed'));
    expect(text.split(formatMrn({ mrnMasked: MRN_MASKED })).length - 1).toBeGreaterThanOrEqual(2);
    expect(text).toContain('MRN ending 7781');
    expect(text).toContain(MATCH_OPEN.qasNameSnapshot);
    expect(text).toContain(MATCH_HIDDEN.qasNameSnapshot);
  });

  // @spec UI-SCORE-REVIEW-017, UI-SCORE-REVIEW-025, UI-SCORE-REVIEW-028, EVAL-PREVIEW-018
  it('enables Submit only once the acknowledgement reason has at least 10 characters, listing the missing reason beside it until then', async () => {
    const { app } = await openDraft({ preview: { duplicateMatches: [MATCH_OPEN] } });
    await clickReview(app);

    expect(isDisabled(submitButton())).toBe(true);
    expect(besideSubmit()).toMatch(/reason|acknowledg/i);

    await typeText(app, ackReason(), 'Same call');
    expect(ackReason()).toHaveValue('Same call');
    expect(isDisabled(submitButton()), '9 characters are not enough').toBe(true);

    await typeText(app, ackReason(), '.');
    expect(isDisabled(submitButton()), '10 characters').toBe(false);
  });

  // @spec UI-SCORE-REVIEW-025, EVAL-PREVIEW-018
  it('enables Submit at once when canSubmit is true and nothing else is required', async () => {
    const { app } = await openDraft();
    await clickReview(app);

    expect(reviewSection('Possible duplicates')).toBeNull();
    expect(reviewSection('Overdue')).toBeNull();
    expect(isDisabled(submitButton())).toBe(false);
  });
});

describe('Overdue', () => {
  // @spec UI-SCORE-REVIEW-018, UI-SCORE-REVIEW-019
  it('shows the stage and its deadline and collects a breach category from breachRequirement.categories and an explanation', async () => {
    const record = draftWithDeadline(OVERDUE_DEADLINE_ISO);
    const { app } = await openDraft({ record, preview: { breachRequirement: breachRequirementFor(record) } });
    await clickReview(app);

    const section = reviewSection('Overdue');
    expect(section).not.toBeNull();
    expect(norm(section.textContent)).toContain(STAGE_LABELS.qas_submission);
    expect([...section.querySelectorAll('time')].map((t) => t.getAttribute('datetime'))).toContain(OVERDUE_DEADLINE_ISO);

    const category = breachControl(/category/i);
    const explanation = breachControl(/explanation/i);
    expect(category).not.toBeNull();
    expect(explanation).not.toBeNull();
    expect(explanation.tagName).toBe('TEXTAREA');

    await app.user.click(category);
    await settle(10);
    expect(screen.getAllByRole('option').map((o) => norm(o.textContent))).toEqual(CATEGORIES.map((c) => c.label));
    await app.user.keyboard('{Escape}');
    await settle(10);
  });

  // @spec UI-SCORE-REVIEW-018, UI-DS-TZ-006
  it("shows the deadline in the frozen calendar zone of the attempt the breach requirement names, never marked as missing a zone", async () => {
    const record = draftWithDeadline(OVERDUE_DEADLINE_ISO);
    const errors = vi.spyOn(console, 'error');
    const { app } = await openDraft({ record, preview: { breachRequirement: breachRequirementFor(record) } });
    await clickReview(app);

    const text = norm(reviewSection('Overdue').textContent);
    // 22:00Z on Wednesday 2026-10-07 is 6:00 PM in the attempt's America/New_York calendar.
    expect(text).toContain('6:00 PM EDT');
    expect(text).not.toContain('(timezone missing)');
    expect(errors.mock.calls.map((c) => String(c[0])).filter((m) => m.includes('no display timezone'))).toEqual([]);
    errors.mockRestore();
  });

  // @spec UI-SCORE-REVIEW-020
  it('also collects an other reason only while the chosen category is of kind other', async () => {
    const record = draftWithDeadline(OVERDUE_DEADLINE_ISO);
    const { app } = await openDraft({ record, preview: { breachRequirement: breachRequirementFor(record) } });
    await clickReview(app);

    expect(breachControl(/other reason/i)).toBeNull();
    await chooseOption(app.user, breachControl(/category/i), 'Workload');
    expect(breachControl(/other reason/i)).toBeNull();
    await chooseOption(app.user, breachControl(/category/i), 'Other');
    expect(breachControl(/other reason/i)).not.toBeNull();
    await chooseOption(app.user, breachControl(/category/i), 'Awaiting information');
    expect(breachControl(/other reason/i)).toBeNull();
  });

  // @spec UI-SCORE-REVIEW-025, UI-SCORE-REVIEW-028, EVAL-PREVIEW-018
  it('keeps Submit disabled until the breach inputs are valid, listing what is missing beside it', async () => {
    const record = draftWithDeadline(OVERDUE_DEADLINE_ISO);
    const { app } = await openDraft({ record, preview: { breachRequirement: breachRequirementFor(record) } });
    await clickReview(app);

    expect(isDisabled(submitButton())).toBe(true);
    expect(besideSubmit()).toMatch(/breach|category|explanation|explain/i);

    await chooseOption(app.user, breachControl(/category/i), 'Other');
    await typeText(app, breachControl(/explanation/i), EXPLANATION);
    expect(isDisabled(submitButton()), 'Other needs its reason').toBe(true);
    await typeText(app, breachControl(/other reason/i), OTHER_REASON);
    expect(isDisabled(submitButton())).toBe(false);
  });
});

describe('confirming', () => {
  // @spec EVAL-PREVIEW-013, EVAL-PREVIEW-001
  it('sends submit with the previewed baseVersion, the breach documentation and the duplicate acknowledgement, after the preview', async () => {
    const record = draftWithDeadline(OVERDUE_DEADLINE_ISO);
    const { app } = await openDraft({ record, preview: { duplicateMatches: [MATCH_OPEN], breachRequirement: breachRequirementFor(record) } });
    await clickReview(app);
    await typeText(app, ackReason(), ACK_REASON);
    await fillBreach(app, 'Workload', EXPLANATION);
    expect(isDisabled(submitButton())).toBe(false);

    await app.user.click(submitButton());
    await settle(40);

    const submits = app.actions(EVAL_ID, 'submit');
    expect(submits).toHaveLength(1);
    const { body } = submits[0];
    expect(body.baseVersion).toBe(record.version);
    expect(body.breach).toEqual(expect.objectContaining({ breachCategoryId: CATEGORIES[0].id, explanation: EXPLANATION }));
    expect(body.duplicateAcknowledgement).toEqual({ matchedEvaluationIds: [MATCH_OPEN.id], reason: ACK_REASON });
    const previewAt = indexOfRequest(app, (r) => r.path === PREVIEW_PATH);
    const submitAt = indexOfRequest(app, (r) => r.path === `/api/evaluations/${EVAL_ID}/actions/submit`);
    expect(previewAt).toBeGreaterThanOrEqual(0);
    expect(submitAt).toBeGreaterThan(previewAt);
  });

  // @spec EVAL-PREVIEW-013
  it('for a form not yet created sends the create with submit: true and exactly the previewed content', async () => {
    const { app } = await openDraft({ hash: NEW_FORM_HASH, records: [], preview: {}, ...NEW_FORM_START_SAVE_FAILS });
    await fillNewForm(app);
    const from = app.fake.requests.length;
    await clickReview(app);
    const [preview] = previewsSince(app, from);
    const createsBefore = app.creates().length;

    await app.user.click(submitButton());
    await settle(40);

    const creates = app.creates().slice(createsBefore);
    expect(creates).toHaveLength(1);
    expect(creates[0].body.submit).toBe(true);
    expect(creates[0].body.programCode).toBe('HAVEN');
    expect(creates[0].body.content).toEqual(preview.body.contentPatch);
  });

  // @spec EVAL-PREVIEW-016
  it('shows the breach fields in place when the confirmation is rejected with BREACH_DOCUMENTATION_REQUIRED, keeping the entered values', async () => {
    const message = 'This stage passed its deadline. Choose a breach category and explain the delay to continue.';
    const { app } = await openDraft({
      preview: { duplicateMatches: [MATCH_OPEN] },
      actionResponders: { submit: [replyError(422, 'BREACH_DOCUMENTATION_REQUIRED', message, { categories: CATEGORIES.map((c) => ({ ...c })) })] },
    });
    await clickReview(app);
    expect(reviewSection('Overdue')).toBeNull();
    await typeText(app, ackReason(), ACK_REASON);

    await app.user.click(submitButton());
    await settle(40);

    expect(hashHasStep()).toBe(true);
    expect(reviewSection('Overdue')).not.toBeNull();
    expect(breachControl(/category/i)).not.toBeNull();
    expect(breachControl(/explanation/i)).not.toBeNull();
    await app.user.click(breachControl(/category/i));
    await settle(10);
    expect(screen.getAllByRole('option').map((o) => norm(o.textContent))).toEqual(CATEGORIES.map((c) => c.label));
    await app.user.keyboard('{Escape}');
    await settle(10);
    expect(ackReason()).toHaveValue(ACK_REASON);
  });

  // @spec EVAL-PREVIEW-016
  it('shows new duplicate matches in place when the confirmation is rejected with them, keeping the reason', async () => {
    const { app } = await openDraft({
      preview: { duplicateMatches: [MATCH_OPEN] },
      actionResponders: {
        submit: [
          replyError(422, 'VALIDATION_FAILED', 'Acknowledge every possible duplicate before you submit.', { duplicateMatches: [MATCH_OPEN, MATCH_NEW] }),
        ],
      },
    });
    await clickReview(app);
    await typeText(app, ackReason(), ACK_REASON);

    await app.user.click(submitButton());
    await settle(40);

    expect(hashHasStep()).toBe(true);
    const text = norm(reviewSection('Possible duplicates').textContent);
    expect(text).toContain(MATCH_OPEN.id);
    expect(text).toContain(MATCH_NEW.id);
    expect(ackReason()).toHaveValue(ACK_REASON);
  });
});

describe('while the step is open', () => {
  // @spec UI-SCORE-REVIEW-026, UI-SCORE-REVIEW-027
  it('disables Submit when the record changes, re-runs the preview and enables it again with the refreshed notice', async () => {
    const record = cleanDraft();
    const state = await openDraft({ record });
    const { app } = state;
    await clickReview(app);
    expect(isDisabled(submitButton())).toBe(false);
    const from = app.fake.requests.length;

    const held = deferred();
    state.hold = held;
    await app.replaceRecord({ ...app.server.records.get(EVAL_ID), version: record.version + 1, updatedAtIso: START_ISO });

    const rerun = previewsSince(app, from);
    expect(rerun).toHaveLength(1);
    expect(rerun[0].body.evaluationId).toBe(EVAL_ID);
    expect(isDisabled(submitButton()), 'disabled until the re-run returns').toBe(true);

    await act(async () => {
      held.release(previewReply(state));
    });
    await settle(40);

    expect(isDisabled(submitButton())).toBe(false);
    expect(norm(reviewStep().textContent)).toContain(REFRESHED_NOTICE);
  });

  // @spec EVAL-PREVIEW-012
  it('states that the configuration changed and shows the drift when the preview configRevision differs from the loaded one', async () => {
    const revB = 'cfg-9d41a7c2e05b3f86';
    const configs = { HAVEN: draftConfig('HAVEN') };
    const record = cleanDraft();
    const { app } = await openDraft({ record, draftConfigs: configs, preview: { configRevision: revB } });
    // The configuration changes on the server after the form loaded it.
    configs.HAVEN = { ...draftConfig('HAVEN'), configRevision: revB, rubrics: draftConfig('HAVEN').rubrics.map((r) => (r.code === 'L3' ? { ...r, weight: 60 } : { ...r, weight: 20 })) };
    app.server.records.set(EVAL_ID, {
      ...record,
      configDrift: {
        configRevision: revB,
        removedRubricCodes: [],
        addedRubricCodes: [],
        removedFlagCodes: [],
        addedFlagCodes: [],
        changedWeights: [
          { code: 'L1', from: 40, to: 20 },
          { code: 'L2', from: 30, to: 20 },
          { code: 'L3', from: 30, to: 60 },
        ],
        changedBands: [],
      },
    });

    await clickReview(app);

    const text = norm(reviewStep().textContent);
    expect(text).toMatch(/The (Haven|HAVEN) scoring configuration changed\./);
    expect(text).toMatch(/Weights changed:[^.]*L3/);
    expect(isDisabled(submitButton())).toBe(true);
  });

  // @spec UI-SCORE-REVIEW-030
  it('re-runs actionRequirements for submit every 30 seconds and on window focus, with the directory and the server-corrected clock', async () => {
    const liveSource = () => liveSources.current?.live().find((s) => eventSourceTarget(s).path === '/api/events');
    const { app } = await openDraft();
    await clickReview(app);
    expect(slaSpy.current).not.toBeNull();

    slaSpy.current.mockClear();
    await advance(30_000);
    await settle(10);
    let runs = submitRuns();
    expect(runs.length, 'a run after 30 seconds').toBeGreaterThan(0);
    const [evaluation, action, actor, now, directory] = runs.at(-1);
    expect(evaluation.id).toBe(EVAL_ID);
    expect(action).toBe('submit');
    expect(actor).toEqual(expect.objectContaining({ id: PEOPLE.qas.id, role: 'qas' }));
    expect(Math.abs(Date.parse(now) - Date.now())).toBeLessThanOrEqual(1000);
    const ids = new Set(directory.map((u) => u.id));
    for (const user of DIRECTORY) expect(ids.has(user.id), user.id).toBe(true);

    // The server clock runs two minutes ahead of the browser: `now` follows the server.
    const source = liveSource();
    expect(source).toBeTruthy();
    await act(async () => {
      source.emit('heartbeat', heartbeatEvent(new Date(Date.now() + 120_000).toISOString(), { storeRev: app.server.storeRev }));
    });
    await settle(20);
    slaSpy.current.mockClear();
    await advance(30_000);
    await settle(10);
    runs = submitRuns();
    expect(runs.length).toBeGreaterThan(0);
    expect(Math.abs(Date.parse(runs.at(-1)[3]) - (Date.now() + 120_000))).toBeLessThanOrEqual(1000);

    slaSpy.current.mockClear();
    await act(async () => {
      window.dispatchEvent(new FocusEvent('focus'));
    });
    await settle(20);
    expect(submitRuns().length, 'a run when the window regains focus').toBeGreaterThan(0);
  });

  // @spec UI-SCORE-REVIEW-030, UI-SCORE-REVIEW-031, UI-SCORE-REVIEW-018, UI-SCORE-REVIEW-025, UI-SCORE-REVIEW-026
  it('at the deadline shows the Overdue section with its notice without a reload or a new preview, keeping the entered values', async () => {
    // The deadline falls 45 seconds after START_ISO: after the 30-second run, before the 60-second one.
    const deadlineIso = new Date(Date.parse(START_ISO) + 45_000).toISOString();
    const record = draftWithDeadline(deadlineIso, '2026-10-08T07:00:00.000Z');
    const { app } = await openDraft({ record, preview: { duplicateMatches: [MATCH_OPEN] } });
    await clickReview(app);
    expect(reviewSection('Overdue')).toBeNull();
    await typeText(app, ackReason(), ACK_REASON);
    expect(isDisabled(submitButton())).toBe(false);
    const from = app.fake.requests.length;
    slaSpy.current.mockClear();

    // Up to just before the deadline: no run sees the deadline passed.
    await advance(Date.parse(deadlineIso) - Date.now() - 500);
    expect(submitRuns().filter((args) => Date.parse(args[3]) >= Date.parse(deadlineIso))).toEqual([]);
    expect(reviewSection('Overdue')).toBeNull();

    await advance(1_500);
    await settle(20);
    expect(Date.now()).toBeLessThan(Date.parse(deadlineIso) + 15_000);
    expect(submitRuns().some((args) => Date.parse(args[3]) >= Date.parse(deadlineIso)), 'a run at the deadline').toBe(true);

    expect(reviewSection('Overdue')).not.toBeNull();
    expect(norm(reviewStep().textContent)).toContain(OVERDUE_NOTICE);
    expect(ackReason()).toHaveValue(ACK_REASON);
    expect(isDisabled(submitButton()), 'the new breach inputs are empty').toBe(true);
    expect(previewsSince(app, from), 'the deadline passing does not re-run the preview').toEqual([]);
    expect(hashHasStep()).toBe(true);
  });
});
