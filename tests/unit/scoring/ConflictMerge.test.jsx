// App-level tests for the scoring form's conflict merge after a
// `409 STALE_VERSION` (sub-slice 4c, area C3): src/scoring/ConflictMerge.jsx
// inside src/scoring/ScoringForm.jsx, over the pure merge of
// src/scoring/merge.js and the write queue of src/scoring/writeQueue.js.
// Covered here: the merge runs on a stale save and on a stale submit with
// base, mine and theirs as the design names them; the merge view lists every
// conflict first with both values and the choices Keep mine and Use theirs,
// then the fields taken from theirs; nothing is sent while it is open; Apply
// is enabled only once every conflict has a choice; Apply makes the latest
// record the confirmed state, sets the merged content and leaves the form
// dirty; the next save is a new intent on the latest version; and a latest
// record that no longer allows `update` gives the preserved-text state
// instead of a merge.
//
// Staged under tests/_pending/unit/scoring/; the 4c pre-flight moves it
// unchanged to tests/unit/scoring/, so the imports below are relative to that
// final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/scoring-form/scoring-form-design.md (Conflict
// Merge; Write Queue rules 4 and 6; Pre-Submission Review: the `409
// STALE_VERSION` row, "The step closes back to the form and the conflict
// merge runs"), the evaluation-page design (When an action disappears while
// the user is typing: the `PreservedText` block with Copy text and Dismiss)
// and docs/research/slice4/decisions-4.md G60 (each write is one DATA intent
// with its own Idempotency-Key) and G78 (ConflictMerge.jsx and merge.js are
// built in 4c).
//
// The App is the black box (tests/unit/helpers/scoring-fixtures.js
// openScoringForm, signed in as the QAS on an own never-submitted draft at
// version 7), fake timers at START_ISO (Thursday 2026-10-08 12:00 EDT). The
// real threeWayMerge of src/scoring/merge.js is wrapped in a spy so a test
// can see the base, mine and theirs the form passed to it.
//
// DOM contract the tests rely on:
//   - the merge view is a dialog or region whose accessible name contains
//     "Review changes";
//   - each conflict is a group named by the field's label (for example "L2
//     comment", "Overall comment") holding both values and the radios "Keep
//     mine" and "Use theirs"; the view's "Apply" button counts as disabled
//     when it has `disabled` or `aria-disabled="true"`;
//   - each field taken from theirs is listed in the view with "Updated by the
//     other change"; after Apply the same text is referenced by that field's
//     aria-describedby;
//   - a rubric comment control has the ID `fieldIdForPath(path)` of
//     src/scoring/fieldPaths.js; the overall comment is labelled "Overall
//     comment"; the MRN is the Call details control labelled "MRN";
//   - the preserved-text state shows the form's typed values in a
//     `PreservedText` block with a "Copy text" button;
//   - the score panel (aside "Score summary") reads "Unsaved changes" while
//     the form is dirty and holds "Save draft" and "Review and submit"; the
//     review step's submit button is named "Submit for QA Lead review".
//
// Vitest project 'ui' (jsdom). Test data only: every name, ID and MRN is
// fictional.

import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { threeWayMerge } from '../../../src/scoring/merge.js';
import { fieldIdForPath } from '../../../src/scoring/fieldPaths.js';
import { advance, replyError } from '../../helpers/server/boot-fake-api.js';
import { validContent } from '../../helpers/server/eval-domain-fixtures.js';
import { mainRegion, PEOPLE, squash, stubClipboard, TEXT } from '../../helpers/ui/evaluation-projections.js';
import {
  closeScoringForm,
  EVAL_ID,
  fieldControl,
  idempotencyKey,
  neverSubmittedDraft,
  openScoringForm,
  rate,
  ratingGroup,
  scorePanel,
  scoringFormRoot,
  settle,
  topBar,
} from '../helpers/scoring-fixtures.js';

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit: renderApp
// re-imports the App after vi.resetModules, which then reuses the transformed modules.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

// The real merge, wrapped so a test can see what the form passed to it.
vi.mock('../../../src/scoring/merge.js', async (importOriginal) => {
  const real = await importOriginal();
  return { ...real, threeWayMerge: vi.fn(real.threeWayMerge) };
});

let clipboard = null;

afterEach(() => {
  clipboard?.restore();
  clipboard = null;
  vi.mocked(threeWayMerge).mockClear();
  closeScoringForm();
});

const EV_HASH = `#/evaluations/${EVAL_ID}`;
const STEP_REVIEW = /[?&]step=review\b/;
const CHANGED_AT = '2026-10-08T15:55:00.000Z';
const STALE_MESSAGE = 'This evaluation changed since you opened it.';
const UPDATED_MARK = 'Updated by the other change';

const MINE_L2 = 'Asked about the missed appointment only at the close of the call.';
const THEIRS_L2 = 'Did not ask about the missed appointment; see 03:10.';
const MINE_OVERALL = 'Polite call; the closing summary covered the next steps.';
const THEIRS_OVERALL = 'Clear call; the closing summary was rushed.';
const THEIRS_MRN = 'TST-0042-7790';

// ---------------------------------------------------------------------------
// Records

/** The QAS's own draft as the form loads it: L1 5, L2 2 with a comment, no overall comment. */
function baseDraft(overrides = {}) {
  return neverSubmittedDraft({ version: 7, ...overrides });
}

/**
 * The latest record another change wrote at version 8: the QA Lead's copy of
 * the draft with `edit(content)` applied (a copy of the base content).
 */
function latestRecord(edit, overrides = {}) {
  const content = structuredClone(baseDraft().content);
  edit(content);
  return neverSubmittedDraft({ version: 8, content, updatedByUserId: PEOPLE.qa_lead.id, updatedAtIso: CHANGED_AT, ...overrides });
}

/** Theirs for the conflict scenario: the L2 comment, the overall comment and the MRN changed. */
function conflictingLatest(overrides = {}) {
  return latestRecord((c) => {
    c.mrn = THEIRS_MRN;
    c.overallComment = THEIRS_OVERALL;
    c.results.L2.comment = THEIRS_L2;
  }, overrides);
}

const stale = (latest) => replyError(409, 'STALE_VERSION', STALE_MESSAGE, { latest });

// ---------------------------------------------------------------------------
// DOM

function accessibleName(el) {
  const labelled = (el.getAttribute('aria-labelledby') ?? '')
    .split(/\s+/)
    .filter(Boolean)
    .map((id) => document.getElementById(id)?.textContent ?? '')
    .join(' ');
  return `${el.getAttribute('aria-label') ?? ''} ${labelled}`;
}

/** The merge view: a dialog or region named "Review changes", or null. */
function mergeView() {
  return (
    [...document.querySelectorAll('[role="dialog"], [role="alertdialog"], [role="region"], section[aria-label], section[aria-labelledby]')].find((el) =>
      /review changes/i.test(accessibleName(el)),
    ) ?? null
  );
}

/** The conflict groups of the merge view: groups holding a "Keep mine" radio. */
function conflictGroups(view = mergeView()) {
  return within(view)
    .queryAllByRole('group')
    .filter((group) => within(group).queryAllByRole('radio', { name: /Keep mine/ }).length > 0);
}

function conflictGroup(name) {
  return conflictGroups().find((group) => name.test(accessibleName(group) + (group.querySelector('legend')?.textContent ?? ''))) ?? null;
}

/** The innermost elements of the merge view whose text holds "Updated by the other change". */
function theirsItems(view = mergeView()) {
  const hits = [...view.querySelectorAll('*')].filter((el) => (el.textContent ?? '').includes(UPDATED_MARK));
  return hits.filter((el) => !hits.some((other) => other !== el && el.contains(other)));
}

/** The entry of the merge view around an "Updated by the other change" mark that names `text`, or null. */
function theirsEntry(text) {
  const view = mergeView();
  for (const mark of theirsItems(view)) {
    let node = mark;
    while (node && node !== view && !squash(node.textContent).includes(squash(text))) node = node.parentElement;
    if (node && node !== view) return node;
  }
  return null;
}

function isDisabled(el) {
  return Boolean(el?.disabled) || el?.getAttribute('aria-disabled') === 'true';
}

function describedText(control) {
  return (control?.getAttribute('aria-describedby') ?? '')
    .split(/\s+/)
    .filter(Boolean)
    .map((id) => document.getElementById(id)?.textContent ?? '')
    .join(' ');
}

const panelButton = (name) => within(scorePanel()).getByRole('button', { name });
const panelText = () => squash(scorePanel()?.textContent);
const l2Comment = () => document.getElementById(fieldIdForPath('content.results.L2.comment'));
const overallComment = () => screen.getByLabelText(/^Overall comment/);
const mrnField = () => fieldControl('MRN');
const isChecked = (radio) => Boolean(radio?.checked) || radio?.getAttribute('aria-checked') === 'true';

async function change(control, value) {
  expect(control).toBeTruthy();
  await act(async () => {
    fireEvent.change(control, { target: { value } });
  });
  await settle(10);
}

async function click(app, element) {
  expect(element).toBeTruthy();
  await app.user.click(element);
  await settle(40);
}

/** The QAS's edits: L1 to 4 (only mine), the L2 comment and the overall comment (both sides). */
async function makeMyEdits(app) {
  await rate(app.user, 'L1', 4);
  await change(l2Comment(), MINE_L2);
  await change(overallComment(), MINE_OVERALL);
}

/** Open the draft, make the edits, Save draft into a 409 STALE_VERSION carrying `latest`. */
async function saveIntoConflict(latest = conflictingLatest()) {
  const app = await openScoringForm({ hash: EV_HASH, records: [baseDraft()], actionResponders: { update: [stale(latest)] } });
  await makeMyEdits(app);
  await click(app, panelButton('Save draft'));
  return app;
}

/** Choose `choice` ("Keep mine" or "Use theirs") in the conflict group named by `name`. */
async function choose(app, name, choice) {
  const group = conflictGroup(name);
  expect(group).not.toBeNull();
  await click(app, within(group).getByRole('radio', { name: new RegExp(choice) }));
}

// ---------------------------------------------------------------------------

describe('a conflicted Save status entry', () => {
  // @spec UI-NAV-SAVE-008
  it('reopens the merge view of the mounted form, with focus inside it, on the record route', async () => {
    const latest = conflictingLatest();
    const app = await saveIntoConflict(latest);
    expect(mergeView()).not.toBeNull();
    await click(app, within(mergeView()).getByRole('button', { name: 'Cancel' }));
    expect(mergeView()).toBeNull();
    // The other change is the server's record now; the entry's refetch reads it.
    app.server.records.set(EVAL_ID, latest);

    await click(app, within(topBar()).getByRole('button', { name: /Needs review/ }));
    const popover = screen.getByRole('dialog', { name: 'Changes that need review' });
    await click(app, within(popover).getByRole('link', { name: EVAL_ID }));

    expect(window.location.hash).toBe(EV_HASH);
    const view = mergeView();
    expect(view, 'the merge view is open again').not.toBeNull();
    expect(view.contains(document.activeElement), 'focus is inside the merge view').toBe(true);
    expect(conflictGroup(/Overall comment/)).not.toBeNull();
    // Still mine in the form: nothing was sent.
    expect(app.writes()).toHaveLength(1);
  });
});

describe('a 409 STALE_VERSION runs the three-way merge', () => {
  // @spec UI-SCORE-MERGE-001, UI-SCORE-QUEUE-028
  it('on a stale save merges with base the confirmed content, mine the form content and theirs details.latest', async () => {
    const latest = conflictingLatest();
    const app = await saveIntoConflict(latest);

    expect(app.writes()).toHaveLength(1);
    expect(threeWayMerge).toHaveBeenCalledTimes(1);
    const [{ base, mine, theirs }] = vi.mocked(threeWayMerge).mock.calls[0];
    expect(base).toMatchObject({ mrn: baseDraft().content.mrn, overallComment: null, results: { L1: { rating: 5 }, L2: { comment: TEXT.l2Comment } } });
    expect(mine).toMatchObject({ mrn: baseDraft().content.mrn, overallComment: MINE_OVERALL, results: { L1: { rating: 4 }, L2: { comment: MINE_L2 } } });
    expect(theirs).toMatchObject({ mrn: THEIRS_MRN, overallComment: THEIRS_OVERALL, results: { L1: { rating: 5 }, L2: { comment: THEIRS_L2 } } });
    expect(mergeView()).not.toBeNull();
  });

  // @spec UI-SCORE-MERGE-001, UI-SCORE-QUEUE-028
  it('on a stale submit closes the review step back to the form and merges with theirs from details.latest', async () => {
    const record = baseDraft({ content: validContent({ overallComment: null }) });
    const latest = neverSubmittedDraft({
      version: 8,
      content: { ...structuredClone(record.content), mrn: THEIRS_MRN },
      updatedByUserId: PEOPLE.qa_lead.id,
      updatedAtIso: CHANGED_AT,
    });
    const app = await openScoringForm({ hash: EV_HASH, records: [record], actionResponders: { submit: [stale(latest)] } });

    await click(app, panelButton('Review and submit'));
    expect(window.location.hash).toMatch(STEP_REVIEW);
    await click(app, within(mainRegion()).getByRole('button', { name: /Submit for QA Lead review/ }));

    expect(app.actions(EVAL_ID, 'submit')).toHaveLength(1);
    expect(window.location.hash).not.toMatch(STEP_REVIEW);
    expect(scoringFormRoot()).not.toBeNull();
    expect(threeWayMerge).toHaveBeenCalledTimes(1);
    const [{ base, mine, theirs }] = vi.mocked(threeWayMerge).mock.calls[0];
    expect(base).toMatchObject({ mrn: record.content.mrn });
    expect(mine).toMatchObject({ mrn: record.content.mrn });
    expect(theirs).toMatchObject({ mrn: THEIRS_MRN });
    expect(mergeView()).not.toBeNull();
    expect(theirsEntry('MRN')).not.toBeNull();
  });
});

describe('the merge view', () => {
  // @spec UI-SCORE-MERGE-007, UI-SCORE-MERGE-004, UI-SCORE-MERGE-005
  it('shows each conflict with both values side by side and the choices Keep mine and Use theirs', async () => {
    await saveIntoConflict();

    const groups = conflictGroups();
    expect(groups).toHaveLength(2);
    const l2 = conflictGroup(/L2/);
    expect(squash(l2.textContent)).toContain(squash(MINE_L2));
    expect(squash(l2.textContent)).toContain(squash(THEIRS_L2));
    const overall = conflictGroup(/Overall comment/i);
    expect(squash(overall.textContent)).toContain(squash(MINE_OVERALL));
    expect(squash(overall.textContent)).toContain(squash(THEIRS_OVERALL));
    for (const group of groups) {
      expect(within(group).getByRole('radio', { name: /Keep mine/ })).toBeTruthy();
      expect(within(group).getByRole('radio', { name: /Use theirs/ })).toBeTruthy();
    }

    // Theirs alone changed the MRN: taken from theirs and marked.
    const mrn = theirsEntry('MRN');
    expect(mrn).not.toBeNull();
    expect(squash(mrn.textContent)).toContain(THEIRS_MRN);
    // Mine alone changed L1: kept, neither a conflict nor taken from theirs.
    expect(conflictGroup(/L1/)).toBeNull();
    expect(theirsEntry('L1')).toBeNull();
  });

  // @spec UI-SCORE-MERGE-008
  it('lists every conflicting field before the fields taken from theirs', async () => {
    await saveIntoConflict();
    const groups = conflictGroups();
    const marks = theirsItems();
    expect(groups.length).toBeGreaterThan(0);
    expect(marks.length).toBeGreaterThan(0);
    for (const group of groups) {
      for (const mark of marks) expect(group.compareDocumentPosition(mark) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  });

  // @spec UI-SCORE-MERGE-009
  it('sends no write while it is open, neither from Ctrl+S nor over time', async () => {
    const app = await saveIntoConflict();
    expect(app.writes()).toHaveLength(1);

    await act(async () => {
      fireEvent.keyDown(document.activeElement ?? document.body, { key: 's', code: 'KeyS', ctrlKey: true });
    });
    await act(async () => {
      await advance(120_000);
    });
    await settle(40);

    expect(mergeView()).not.toBeNull();
    expect(app.writes()).toHaveLength(1);
  });

  // @spec UI-SCORE-MERGE-010
  it('enables Apply only after Keep mine or Use theirs is chosen for every conflict', async () => {
    const app = await saveIntoConflict();
    const apply = () => within(mergeView()).getByRole('button', { name: 'Apply' });

    expect(isDisabled(apply())).toBe(true);
    await choose(app, /L2/, 'Use theirs');
    expect(isDisabled(apply())).toBe(true);
    await choose(app, /Overall comment/i, 'Keep mine');
    expect(isDisabled(apply())).toBe(false);
  });
});

describe('Apply', () => {
  async function applyMerge() {
    const app = await saveIntoConflict();
    await choose(app, /L2/, 'Use theirs');
    await choose(app, /Overall comment/i, 'Keep mine');
    await click(app, within(mergeView()).getByRole('button', { name: 'Apply' }));
    return app;
  }

  // @spec UI-SCORE-MERGE-012, UI-SCORE-MERGE-004, UI-SCORE-MERGE-009
  it('sets the form to the merged content, marks the fields taken from theirs and leaves the form dirty without sending', async () => {
    const app = await applyMerge();

    expect(mergeView()).toBeNull();
    expect(app.writes()).toHaveLength(1);
    expect(overallComment().value).toBe(MINE_OVERALL);
    expect(l2Comment().value).toBe(THEIRS_L2);
    expect(mrnField().value).toBe(THEIRS_MRN);
    expect(isChecked(within(ratingGroup('L1')).getByRole('radio', { name: /^4(|:)/ }))).toBe(true);
    expect(describedText(mrnField())).toContain(UPDATED_MARK);
    expect(panelText()).toContain(squash('Unsaved changes'));
  });

  // @spec UI-SCORE-MERGE-011, UI-SCORE-MERGE-013
  it('makes the latest record the confirmed state: the next save is a new intent on version 8 carrying only the changes against it', async () => {
    const app = await applyMerge();
    const [stalled] = app.writes();

    await click(app, panelButton('Save draft'));

    const [, next] = app.writes();
    expect(next.path).toBe(`/api/evaluations/${EVAL_ID}/actions/update`);
    expect(next.body.baseVersion).toBe(8);
    // Theirs is now the confirmed content: the MRN and the L2 comment taken from it are not resent.
    expect(next.body.content).toEqual({ overallComment: MINE_OVERALL, results: { L1: { rating: 4 } } });
    expect(idempotencyKey(next)).toBeTruthy();
    expect(idempotencyKey(next)).not.toBe(idempotencyKey(stalled));
  });
});

describe('a latest record that no longer allows update', () => {
  const cases = [
    ['submitted from another tab', { status: 'submitted', allowedActions: [], updatedByUserId: PEOPLE.qas.id }],
    ['reassigned to another QAS', { assignedQasUserId: PEOPLE.qa_lead.id, allowedActions: [] }],
    ['deleted', { deleted: { atIso: CHANGED_AT, byUserId: PEOPLE.administrator.id, reason: TEXT.deleteReason }, allowedActions: [] }],
  ];

  // @spec UI-SCORE-MERGE-014
  it.each(cases)('when it was %s, shows the whole form content copyable instead of merging', async (_case, overrides) => {
    const latest = conflictingLatest(overrides);
    const app = await saveIntoConflict(latest);
    // After the open: userEvent.setup() installs its own navigator.clipboard, replacing an earlier stub.
    clipboard = stubClipboard();

    expect(threeWayMerge).not.toHaveBeenCalled();
    expect(mergeView()).toBeNull();
    expect(app.writes()).toHaveLength(1);

    const copy = within(mainRegion()).getByRole('button', { name: /Copy text/ });
    await click(app, copy);
    expect(clipboard.writeText).toHaveBeenCalled();
    const copied = clipboard.writeText.mock.calls.at(-1)[0];
    expect(copied).toContain(MINE_OVERALL);
    expect(copied).toContain(MINE_L2);
    // The whole form, not only the edited fields.
    expect(copied).toContain(baseDraft().content.mrn);
  });
});
