// App-level tests for the pre-submission review step of a rework (build slice
// 5, sub-slice 5b, area A7): src/scoring/ReviewStep.jsx shows a Resubmission
// section from submitPreview's `rework` block. Covered here: the section with
// the rework round, the return reason and the rework targets; every changed
// field from `changedPaths` with its value before and after, a changed MRN as
// "MRN changed" with no value (decisions-5 G109); the line "The QA Lead sees
// these changes in the version comparison."; a round opened by an
// Administrator reopening (no return reason codes, the reopening reason); and
// the drift comparison skipped for an evaluation with a configuration
// snapshot.
//
// Staged under tests/_pending/unit/scoring/; the 5b pre-flight moves it to
// tests/unit/scoring/, so the imports below are relative to that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/scoring-form/scoring-form-design.md (Pre-Submission
// Review: the Resubmission row), the evaluation-workflow design
// (Pre-submission review: submitPreview's `rework` block `{ round,
// returnReason, returnReasonCodes, reworkTargets, changedPaths: [{ path, from,
// to }] }` with a changed `content.mrn` masked; "When the evaluation has a
// configSnapshot (rework), the review skips the drift comparison"), the
// master-data design (Configuration Snapshot) and decisions-5 G109 (the client
// never renders `changedPaths` MRN values).
//
// DOM contract the tests rely on (shared with ReviewStep.test.jsx):
//   - the review step root is the element with `data-slot="review-step"`;
//   - its sections are headed (h2 or h3); the Resubmission section is the
//     `section` of the heading "Resubmission" (or, failing that, its parent);
//   - a changed field's row is the innermost element of the section holding
//     both its before and after values, the before value first;
//   - the actions are the buttons "Back to editing" and "Submit for QA Lead
//     review".
//
// The App is the black box (tests/unit/helpers/rework-fixtures.js
// openReworkForm), fake timers at START_ISO.
//
// Vitest project 'ui' (jsdom). Test data only: every name, MRN and ID is
// fictional.

import { within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { draftConfig, closeScoringForm, EVAL_ID, scorePanel, settle } from '../helpers/scoring-fixtures.js';
import { TEXT } from '../../helpers/ui/evaluation-projections.js';
import {
  CHANGED_PATHS,
  COPY_REWORK,
  openReworkForm,
  returnedEvaluation,
  reviewableContent,
  SNAPSHOT_CONFIG_REVISION,
  SUBMITTED_MRN,
  WORKING_MRN,
} from '../helpers/rework-fixtures.js';

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit: renderApp
// re-imports the App after vi.resetModules, which then reuses the transformed modules.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

afterEach(() => {
  vi.restoreAllMocks();
  closeScoringForm();
});

const PREVIEW_PATH = '/api/evaluations/queries/submitPreview';
const LIVE_REVISION = 'cfg-3a7c90d1e4b25f86';
const DRIFT_STATEMENT = /scoring configuration changed|configuration changed/i;

// ---------------------------------------------------------------------------
// DOM readers and actions

function norm(value) {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();
}

function reviewStep() {
  return document.querySelector('[data-slot="review-step"]');
}

function reviewSection(name, root = reviewStep()) {
  if (!root) return null;
  const heading = [...root.querySelectorAll('h2, h3')].find((h) => norm(h.textContent) === name);
  if (!heading) return null;
  const section = heading.closest('section');
  return section && section !== root ? section : heading.parentElement;
}

function resubmission() {
  return reviewSection(COPY_REWORK.resubmission);
}

/** The innermost element inside `root` whose text holds every one of `texts`. */
function innermostHolding(root, texts) {
  const hits = [...(root?.querySelectorAll('*') ?? [])].filter((el) => texts.every((t) => norm(el.textContent).includes(t)));
  return hits.find((el) => !hits.some((other) => other !== el && el.contains(other))) ?? null;
}

function isDisabled(el) {
  return Boolean(el?.disabled) || el?.getAttribute('aria-disabled') === 'true';
}

async function clickReview(app) {
  await app.user.click(within(scorePanel()).getByRole('button', { name: 'Review and submit' }));
  await settle(60);
}

/** Open a returned evaluation whose working copy passes the client validation, and enter its review step. */
async function openReview({ record = returnedEvaluation({ content: reviewableContent() }), ...options } = {}) {
  const app = await openReworkForm({ record, ...options });
  await clickReview(app);
  expect(reviewStep(), 'the review step is shown').not.toBeNull();
  return app;
}

/** The last four characters of a fictional MRN, as a masked value shows them. */
function lastFour(mrn) {
  return mrn.slice(-4);
}

// ---------------------------------------------------------------------------

describe('the Resubmission section', () => {
  // @spec UI-SCORE-REVIEW-021, EVAL-PREVIEW-009
  it('shows the rework round, the return reason and the rework targets from submitPreview.rework', async () => {
    // Targets that no changed path names, so the section's target text is the targets list.
    const app = await openReview({
      preview: { rework: { reworkTargets: ['L1', 'content.encounterTypeId'], returnReasonCodes: [], changedPaths: [CHANGED_PATHS[2]] } },
    });
    const previews = app.fake.requests.filter((r) => r.method === 'POST' && r.path === PREVIEW_PATH);
    expect(previews.at(-1).body.evaluationId).toBe(EVAL_ID);

    const section = resubmission();
    expect(section, 'the Resubmission section').not.toBeNull();
    const text = norm(section.textContent);
    expect(text).toMatch(/\bround\s*2\b/i);
    expect(text).toContain(TEXT.secondReturnReason);
    expect(text).toMatch(/\bL1\b/);
    expect(text).toContain('Encounter type');
  });

  // @spec UI-SCORE-REVIEW-021, EVAL-PREVIEW-009
  it('shows the round and the reopening reason for a round opened by an Administrator reopening, which carries no return reason codes', async () => {
    await openReview({ record: returnedEvaluation({ origin: 'administrator_reopening', content: reviewableContent() }), preview: { rework: { changedPaths: [CHANGED_PATHS[2]] } } });
    const section = resubmission();
    expect(section, 'the Resubmission section').not.toBeNull();
    const text = norm(section.textContent);
    expect(text).toMatch(/\bround\s*1\b/i);
    expect(text).toContain(TEXT.reopenReason);
  });

  // @spec UI-SCORE-REVIEW-022, EVAL-PREVIEW-009
  it('lists every changed field from changedPaths with its value before and after', async () => {
    await openReview();
    const section = resubmission();
    expect(section, 'the Resubmission section').not.toBeNull();
    const rows = new Set();
    for (const change of CHANGED_PATHS.filter((c) => c.path !== 'content.mrn')) {
      const row = innermostHolding(section, [change.from, change.to]);
      expect(row, `a row for ${change.path}`).not.toBeNull();
      const rowText = norm(row.textContent);
      expect(rowText.indexOf(change.from), `${change.path}: before, then after`).toBeLessThan(rowText.indexOf(change.to));
      rows.add(row);
    }
    expect(rows.size, 'one row per changed field').toBe(CHANGED_PATHS.length - 1);
  });

  // @spec UI-SCORE-REVIEW-022, EVAL-PREVIEW-009
  it('shows a changed MRN as "MRN changed" and never renders the changedPaths MRN values (G109)', async () => {
    await openReview();
    const section = resubmission();
    const text = norm(section.textContent);
    expect(text).toContain(COPY_REWORK.mrnChanged);
    const mrn = CHANGED_PATHS.find((c) => c.path === 'content.mrn');
    expect(text).not.toContain(mrn.from);
    expect(text).not.toContain(mrn.to);
    for (const value of [SUBMITTED_MRN, WORKING_MRN]) {
      expect(text).not.toContain(value);
      expect(text).not.toContain(lastFour(value));
    }
  });

  // @spec UI-SCORE-REVIEW-023
  it('shows "The QA Lead sees these changes in the version comparison."', async () => {
    await openReview();
    expect(norm(resubmission()?.textContent)).toContain(COPY_REWORK.reviewLine);
  });

  // @spec UI-SCORE-REVIEW-021
  it('shows no Resubmission section when the preview carries no rework', async () => {
    await openReview({ preview: { rework: null } });
    expect(resubmission()).toBeNull();
    expect(norm(reviewStep().textContent)).not.toContain(COPY_REWORK.reviewLine);
  });
});

describe('no drift comparison for a snapshot', () => {
  // @spec MDATA-SNAP-015, EVAL-FORM-002
  it("skips the drift comparison: the preview names the snapshot's revision, the live configuration another, and the step says nothing changed and keeps Submit enabled", async () => {
    const live = draftConfig('HAVEN', { configRevision: LIVE_REVISION });
    await openReview({ draftConfigs: { HAVEN: live } });
    expect(SNAPSHOT_CONFIG_REVISION).not.toBe(LIVE_REVISION);

    const step = reviewStep();
    expect(norm(step.textContent)).not.toMatch(DRIFT_STATEMENT);
    expect(reviewSection('Configuration changed')).toBeNull();
    const submit = within(step).getByRole('button', { name: /Submit for QA Lead review/ });
    expect(isDisabled(submit), 'Submit is enabled').toBe(false);
  });

  // @spec EVAL-PREVIEW-012
  it('skips the comparison even when the preview names a revision other than the one the form loaded: no statement, no reload, and no configRevision on submit', async () => {
    const record = returnedEvaluation({ content: reviewableContent() });
    expect(record.configSnapshot).toBeTruthy();
    const app = await openReworkForm({ record, preview: { configRevision: LIVE_REVISION } });
    const loads = app.draftConfigRequests().length;
    await clickReview(app);
    expect(reviewStep(), 'the review step is shown').not.toBeNull();

    const step = reviewStep();
    expect(norm(step.textContent)).not.toMatch(DRIFT_STATEMENT);
    expect(norm(step.textContent)).not.toMatch(/Weights changed|Thresholds changed|Review the configuration changes above\./);
    const submit = within(step).getByRole('button', { name: /Submit for QA Lead review/ });
    expect(isDisabled(submit), 'Submit is enabled').toBe(false);
    expect(app.draftConfigRequests(), 'no configuration reload').toHaveLength(loads);

    await app.user.click(submit);
    await settle(40);
    const submits = app.actions(record.id, 'submit');
    expect(submits).toHaveLength(1);
    expect(submits[0].body).not.toHaveProperty('configRevision');
  });
});
