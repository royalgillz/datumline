// App-level tests for the conflicts and refusals of the review decision panel
// (build slice 5, sub-slice 5b, area A4): src/evaluation/ActionPanel.jsx with
// src/evaluation/panels/ReviewPanel.jsx on the evaluation page in `review`
// mode, with the results the shared handler src/evaluation/actionResults.js
// gives a panel context. Covered here: 409 STALE_VERSION through the conflict
// dialog (src/evaluation/ConflictDialog.jsx) with Review latest and Discard my
// input, never retried by itself; 409 INVALID_TRANSITION and 403
// NOT_CURRENT_OWNER refetching the record and entering the preserved-text
// state; 403 FORBIDDEN and 404 NOT_FOUND keeping a dirty panel on the page
// under the record guard; Review changes on the changed-remotely banner
// opening the panel's conflict view without a write (UI-PAGE-BANNER-008,
// G124); the conflicted Save status entry reopening the panel's conflict view
// through its `review` handler (UI-NAV-SAVE-008 panel half, G122). The sends
// and the 2xx and 422 results are review-panel-results.test.jsx.
//
// Staged under tests/_pending/unit/evaluation/; the 5b pre-flight moves it
// unchanged to tests/unit/evaluation/, so the imports below are relative to
// that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md
// (Results, Errors, and Conflicts; When an action disappears while the user
// is typing; Banners: the changed-remotely row; Action Panels: "Each send is
// one intent"), docs/intent/workspace-ui/shell-and-navigation (Save Status:
// the conflict row opens UI-PAGE's panel or dialog conflict view) and
// decisions G122 and G124 in docs/research/slice5/decisions-5.md.
//
// Partial in slice 5: every UI-PAGE-ERR ID cited here (the review panel half;
// the coaching and verification panels join in slice 6), UI-PAGE-BANNER-008
// (its panel branch), UI-NAV-SAVE-008 (its panel half; the dialog half
// belongs to the slice-4 closure and has no test here, G122) and
// UI-PAGE-INTENT-004 (its base version half).
//
// The App is the black box: tests/unit/helpers/scoring-fixtures.js
// openScoringForm signs in the QA Lead, serves the record reads from
// `server.records` and takes the record actions from `server.actionQueues`
// (a responder may change the stored record first, so a refetch sees the
// server's new state); `replaceRecord` sends a DATA `change` ref on the open
// stream. Fake timers at START_ISO (Thursday 2026-10-08 12:00 EDT). The QA
// Lead types a Close, not escalated comment on the High-severity submitted
// evaluation at version 7 while someone else changes it at 11:55 AM EDT.
//
// DOM contract (with review-panel-results.test.jsx and dialog-errors.test.jsx):
//   - the review panel is the element carrying data-shortcut-region that
//     holds the h2 "Review decision"; action cards are radios whose name
//     starts with the ACTION_LABELS label; the primary button is named
//     exactly that label; the comment is the textbox named "Comment"; the
//     breach category is the combobox named "Breach category";
//   - the conflict dialog is a dialog whose text holds "{ID} changed while
//     you were working", with the buttons "Review latest" and "Discard my
//     input";
//   - the preserved-text state is "{action label} is no longer available:
//     {reason}." with UI-DS PreservedText (buttons "Copy text" and
//     "Dismiss");
//   - the changed-remotely banner is a page banner holding "changed this
//     evaluation" and a "Review changes" button;
//   - the record guard message is GUARD_MESSAGE of evaluation-projections.js;
//   - the Save status shows "Needs review" for a conflicted intent; its
//     popover "Changes that need review" links the record by its ID.
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is fictional.

import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { ACTION_LABELS, label, STATUS_LABELS, TIMELINE_KIND_LABELS } from '../../../src/ui/labels.js';
import { advance, reply, STORE_EPOCH, userId } from '../../helpers/server/boot-fake-api.js';
import { bodyText } from '../../helpers/server/signin-app-harness.js';
import {
  activeAttemptOf,
  bannerContaining,
  closedRecord,
  GUARD_MESSAGE,
  mainRegion,
  PEOPLE,
  squash,
  storedAttempt,
  submittedForReview,
} from '../../helpers/ui/evaluation-projections.js';
import { userAttemptOwner } from '../../helpers/ui/work-item-fixtures.js';
import { closeScoringForm, EVAL_ID, guardDialog, idempotencyKey, openScoringForm, settle, topBar } from '../helpers/scoring-fixtures.js';

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit: renderApp
// re-imports the App after vi.resetModules, which then reuses the transformed modules.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const HASH = `#/evaluations/${EVAL_ID}`;
const RECORD_PATH = `/api/evaluations/${EVAL_ID}`;
const CLOSE = ACTION_LABELS.closeNotEscalated;
const COMMENT = 'Scores match the call; the gaps are minor and need no coaching.';
/** 11:55 AM EDT on Thursday 2026-10-08, five minutes before START_ISO. */
const CHANGED_AT = '2026-10-08T15:55:00.000Z';
const ADMIN = PEOPLE.administrator;
// userId(9): no directory user holds it, so the names come from the record's snapshots.
const QA_LEAD_TWO = Object.freeze({ id: userId(9), name: 'Test QA Lead Two', role: 'qa_lead' });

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

/** The three review decisions on a High-severity submitted evaluation; `extra` adds requires to each. */
function reviewActions(extra = {}) {
  return [
    entry('closeNotEscalated', { comment: true, ...extra }, 10),
    entry('returnForRework', { reason: true, returnReasonCodes: true, ...extra }),
    entry('assignToOperations', { instructions: true, ...extra }),
  ];
}

const RETURN_REASON_OPTIONS = Object.freeze([
  Object.freeze({ code: 'rating_too_high', label: 'Rating too high' }),
  Object.freeze({ code: 'evidence_missing', label: 'Evidence missing' }),
]);

function timelineEntry(kind, atIso, actor, extra = {}) {
  return {
    key: `${kind}:${atIso}`,
    atIso,
    kind,
    actorUserId: actor.id,
    actorNameSnapshot: actor.name,
    actorRole: actor.role,
    reason: null,
    stageType: null,
    attemptId: null,
    outcome: null,
    breachCategoryLabelSnapshot: null,
    versionNumber: null,
    statusAfter: null,
    ...extra,
  };
}

// The acknowledgement comes before the base version, so the conflict view never lists it.
const ACKNOWLEDGED = timelineEntry('duplicate_acknowledged', '2026-10-02T16:59:00.000Z', PEOPLE.qas);
const SUBMITTED = timelineEntry('submitted', '2026-10-02T17:00:00.000Z', PEOPLE.qas, { versionNumber: 1, statusAfter: 'submitted' });
const REASSIGNED = timelineEntry('sla_reassigned', CHANGED_AT, ADMIN, { reason: 'Covering for planned leave.', stageType: 'qa_lead_review' });
const CLOSED_BY_LEAD_TWO = timelineEntry('closed_not_escalated', CHANGED_AT, QA_LEAD_TWO, { statusAfter: 'closed' });
const REASSIGNED_TO_LEAD_TWO = timelineEntry('sla_reassigned', CHANGED_AT, ADMIN, { reason: 'Test QA Lead Two takes this review.', stageType: 'qa_lead_review' });

// ---------------------------------------------------------------------------
// Records

/** The submitted evaluation the QA Lead opened at version 7, its review attempt on time. */
function reviewRecord(overrides = {}) {
  return submittedForReview({
    version: 7,
    allowedActions: reviewActions(),
    returnReasonOptions: [...RETURN_REASON_OPTIONS],
    timeline: [ACKNOWLEDGED, SUBMITTED],
    ...overrides,
  });
}

/** Version 8 after the Administrator's stage reassignment at 11:55 AM EDT; the review decisions stay allowed. */
function reassignedForReview(overrides = {}) {
  return reviewRecord({
    version: 8,
    updatedByUserId: ADMIN.id,
    updatedAtIso: CHANGED_AT,
    timeline: [ACKNOWLEDGED, SUBMITTED, REASSIGNED],
    ...overrides,
  });
}

/** Version 8 whose open QA Lead Review attempt passed its deadline on Wednesday: breach documentation is now required. */
function overdueForReview() {
  const base = submittedForReview();
  const overdue = storedAttempt({
    n: 2,
    stageType: 'qa_lead_review',
    owner: null,
    startedAtIso: '2026-10-07T13:00:00.000Z',
    dueSoonAtIso: '2026-10-07T17:30:00.000Z',
    deadlineIso: '2026-10-07T22:00:00.000Z',
    followUpAtIso: '2026-10-08T22:00:00.000Z',
  });
  return reassignedForReview({
    slaAttempts: [base.slaAttempts[0], overdue],
    activeAttempt: activeAttemptOf(overdue),
    allowedActions: reviewActions({ breach: true }),
  });
}

/** Version 8 after another QA Lead closed it, not escalated, at 11:55 AM EDT: no review decision is left. */
function closedByLeadTwo() {
  const closed = closedRecord({ version: 8, allowedActions: [], updatedByUserId: QA_LEAD_TWO.id, updatedAtIso: CHANGED_AT, timeline: [ACKNOWLEDGED, SUBMITTED, CLOSED_BY_LEAD_TWO] });
  return { ...closed, closedAtIso: CHANGED_AT, closure: { ...closed.closure, atIso: CHANGED_AT, byUserId: QA_LEAD_TWO.id } };
}

/** Version 8 after the Administrator assigned the review stage to Test QA Lead Two: the reader lost every decision. */
function reassignedToLeadTwo() {
  const base = submittedForReview();
  const attempt = storedAttempt({ n: 2, stageType: 'qa_lead_review', owner: QA_LEAD_TWO });
  return reviewRecord({
    version: 8,
    slaAttempts: [base.slaAttempts[0], attempt],
    activeAttempt: { ...activeAttemptOf(attempt), currentOwner: userAttemptOwner(QA_LEAD_TWO, 2) },
    allowedActions: [],
    updatedByUserId: ADMIN.id,
    updatedAtIso: CHANGED_AT,
    timeline: [ACKNOWLEDGED, SUBMITTED, REASSIGNED_TO_LEAD_TWO],
  });
}

// ---------------------------------------------------------------------------
// Responses

function actionOk(record) {
  return reply(200, { data: record, effects: { created: [], changed: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 43, auditEventIds: [], idempotentReplay: false } });
}

function failure(status, code, message, { fields = {}, details = {}, requestId = `req-${code.toLowerCase().replace(/_/g, '-')}` } = {}) {
  return reply(status, { error: { code, message, fields, details: { requestId, ...details } } });
}

// ---------------------------------------------------------------------------
// The page and its panel

let app = null;

afterEach(() => {
  closeScoringForm();
  app = null;
});

async function openReview(queue = {}, record = reviewRecord()) {
  app = await openScoringForm({ role: 'qa_lead', hash: HASH, records: [record] });
  for (const [name, list] of Object.entries(queue)) app.server.actionQueues[name] = [...list];
  await settle(40);
  return app;
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function reviewPanel() {
  const heading = [...document.querySelectorAll('h2')].find((h) => squash(h.textContent) === squash('Review decision'));
  return heading?.closest('[data-shortcut-region]') ?? null;
}

function panel() {
  const found = reviewPanel();
  expect(found, 'the review decision panel').not.toBeNull();
  return found;
}

async function click(element) {
  expect(element).toBeTruthy();
  await app.user.click(element);
  await settle(40);
}

async function type(control, value) {
  expect(control).toBeTruthy();
  await act(async () => {
    fireEvent.change(control, { target: { value } });
  });
  await settle(10);
}

function commentBox() {
  return within(panel()).getByRole('textbox', { name: /Comment/i });
}

/** Open the page, choose Close, not escalated and type COMMENT. */
async function dirtyClosePanel(queue) {
  await openReview({ closeNotEscalated: queue });
  await click(within(panel()).getByRole('radio', { name: new RegExp(`^${escapeRegExp(CLOSE)}`) }));
  await type(commentBox(), COMMENT);
}

async function sendClose() {
  await click(within(panel()).getByRole('button', { name: CLOSE }));
}

function closeSends() {
  return app.actions(EVAL_ID, 'closeNotEscalated');
}

function recordReads() {
  return app.fake.requestsTo('GET', RECORD_PATH).length;
}

/** The innermost dialog whose text holds the conflict title, or null. */
function conflictDialog() {
  const title = squash(`${EVAL_ID} changed while you were working`);
  const hits = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].filter((el) => squash(el.textContent).includes(title));
  return hits.find((el) => !hits.some((other) => other !== el && el.contains(other))) ?? null;
}

/** The preserved-text block holding `text`: the smallest element with it and a Copy text button. */
function preservedBlock(text) {
  const hits = [...document.querySelectorAll('div, section')].filter(
    (el) => (el.textContent ?? '').includes(text) && within(el).queryByRole('button', { name: 'Copy text' }) && within(el).queryByRole('button', { name: 'Dismiss' }),
  );
  return hits.find((el) => !hits.some((other) => other !== el && el.contains(other))) ?? null;
}

function enabledButtonsNamed(name) {
  return screen.queryAllByRole('button', { name }).filter((b) => !b.disabled && b.getAttribute('aria-disabled') !== 'true');
}

/** The conflict view shows who, when, the status before and after, and only the timeline entries after the base version. */
function expectConflictContent(view, actor = ADMIN) {
  const text = squash(view.textContent);
  expect(text).toContain(squash(actor.name));
  expect(view.textContent).toMatch(/11:55\s*AM/);
  expect(text).toContain(squash(label(STATUS_LABELS, 'submitted')));
  expect(text).toContain(squash(TIMELINE_KIND_LABELS.sla_reassigned));
  expect(text, 'the entry from before the base version is not part of the change').not.toContain(squash(TIMELINE_KIND_LABELS.duplicate_acknowledged));
}

// ---------------------------------------------------------------------------

describe('409 STALE_VERSION', () => {
  /** The QA Lead's dirty panel refused as stale, with `latest` stored and sent as details.latest. */
  async function stale(latest) {
    await dirtyClosePanel([
      () => {
        app.server.records.set(EVAL_ID, latest);
        return failure(409, 'STALE_VERSION', 'This evaluation changed after you opened it.', { details: { latest }, requestId: 'req-close-stale' });
      },
    ]);
    await sendClose();
    return conflictDialog();
  }

  // @spec UI-PAGE-ERR-016
  it('opens the conflict dialog "{ID} changed while you were working" with who, when, the status before and after and the timeline since the base version', async () => {
    const view = await stale(reassignedForReview());
    expect(view, 'the conflict dialog').not.toBeNull();
    expectConflictContent(view);
  });

  // @spec UI-PAGE-ERR-017
  it('offers Review latest and Discard my input', async () => {
    const view = await stale(reassignedForReview());
    expect(within(view).getByRole('button', { name: 'Review latest' })).toBeEnabled();
    expect(within(view).getByRole('button', { name: 'Discard my input' })).toBeEnabled();
  });

  // @spec UI-PAGE-ERR-018, UI-PAGE-ERR-020, UI-PAGE-INTENT-004
  it('on Review latest re-binds the panel to the latest record and sends a new intent on its version', async () => {
    const view = await stale(reassignedForReview());
    app.server.actionQueues.closeNotEscalated = [actionOk(closedRecord({ version: 9, allowedActions: [] }))];

    await click(within(view).getByRole('button', { name: 'Review latest' }));
    expect(conflictDialog()).toBeNull();
    expect(reviewPanel(), 'the review panel stays').not.toBeNull();
    expect(commentBox()).toHaveValue(COMMENT);

    await sendClose();
    const sends = closeSends();
    expect(sends).toHaveLength(2);
    expect(sends[0].body.baseVersion).toBe(7);
    expect(sends[1].body.baseVersion).toBe(8);
    expect(sends[1].body.comment).toBe(COMMENT);
    expect(idempotencyKey(sends[1])).toBeTruthy();
    expect(idempotencyKey(sends[1])).not.toBe(idempotencyKey(sends[0]));
  });

  // @spec UI-PAGE-ERR-019
  it('on Review latest keeps the typed comment and re-checks it against the latest requires (breach now required)', async () => {
    const view = await stale(overdueForReview());
    await click(within(view).getByRole('button', { name: 'Review latest' }));

    expect(commentBox()).toHaveValue(COMMENT);
    expect(within(panel()).getByRole('combobox', { name: /Breach category/i }), 'the breach fields the latest record requires').toBeTruthy();
    expect(within(panel()).getByRole('button', { name: CLOSE }), 'held until the breach fields are filled').toBeDisabled();
    expect(closeSends()).toHaveLength(1);
  });

  // @spec UI-PAGE-ERR-021
  it('on Review latest with Close, not escalated no longer allowed enters the preserved-text state with the typed comment', async () => {
    const view = await stale(closedByLeadTwo());
    await click(within(view).getByRole('button', { name: 'Review latest' }));

    expect(bodyText()).toContain(`${CLOSE} is no longer available:`);
    expect(preservedBlock(COMMENT), 'the typed comment in PreservedText').not.toBeNull();
    expect(enabledButtonsNamed(CLOSE)).toHaveLength(0);
    expect(closeSends()).toHaveLength(1);
  });

  // @spec UI-PAGE-ERR-022
  it('on Discard my input clears the inputs and re-binds the panel to the latest record', async () => {
    const view = await stale(reassignedForReview());
    app.server.actionQueues.closeNotEscalated = [actionOk(closedRecord({ version: 9, allowedActions: [] }))];

    await click(within(view).getByRole('button', { name: 'Discard my input' }));
    expect(conflictDialog()).toBeNull();
    const typed = [...(reviewPanel()?.querySelectorAll('textarea, input') ?? [])].filter((el) => el.value === COMMENT);
    expect(typed, 'the typed comment is gone').toEqual([]);

    const fresh = 'Reviewed again after the reassignment; minor gaps only.';
    if (!within(panel()).queryByRole('textbox', { name: /Comment/i })) {
      await click(within(panel()).getByRole('radio', { name: new RegExp(`^${escapeRegExp(CLOSE)}`) }));
    }
    await type(commentBox(), fresh);
    await sendClose();
    const sends = closeSends();
    expect(sends).toHaveLength(2);
    expect(sends[1].body).toMatchObject({ baseVersion: 8, comment: fresh });
  });

  // @spec UI-PAGE-ERR-023
  it('never sends the refused decision again by itself', async () => {
    await stale(reassignedForReview());
    expect(closeSends()).toHaveLength(1);
    await act(async () => {
      await advance(120_000);
    });
    await settle(20);
    expect(closeSends()).toHaveLength(1);
  });

  // @spec UI-NAV-SAVE-008
  it('reopens the panel conflict view when the user picks the conflicted entry in the Save status popover', async () => {
    const view = await stale(reassignedForReview());
    await click(within(view).getByRole('button', { name: 'Review latest' }));
    expect(conflictDialog()).toBeNull();

    // The popover entry's own handler is under test, so the clicks are dispatched directly.
    await act(async () => {
      fireEvent.click(within(topBar()).getByRole('button', { name: /Needs review/ }));
    });
    await settle(40);
    const popover = screen.getByRole('dialog', { name: 'Changes that need review' });
    await act(async () => {
      fireEvent.click(within(popover).getByRole('link', { name: EVAL_ID }));
    });
    await settle(40);

    const again = conflictDialog();
    expect(again, 'the conflict view is open again').not.toBeNull();
    expect(squash(again.textContent)).toContain(squash(TIMELINE_KIND_LABELS.sla_reassigned));
    expect(closeSends(), 'picking the entry sends nothing').toHaveLength(1);

    await click(within(again).getByRole('button', { name: 'Review latest' }));
    expect(conflictDialog()).toBeNull();
    expect(commentBox(), 'the panel keeps the typed comment').toHaveValue(COMMENT);
  });
});

describe('Review changes on the changed-remotely banner', () => {
  // @spec UI-PAGE-BANNER-008
  it('opens the conflict view of the dirty review panel without sending any write', async () => {
    await dirtyClosePanel([]);
    await app.replaceRecord(reassignedForReview());
    const writesBefore = app.writes().length;

    const banner = bannerContaining('changed this evaluation');
    expect(banner, 'the changed-remotely banner').not.toBeNull();
    await click(within(banner).getByRole('button', { name: 'Review changes' }));

    expect(app.writes().length, 'no write sent').toBe(writesBefore);
    expect(closeSends()).toHaveLength(0);
    const view = conflictDialog();
    expect(view, 'the panel conflict view').not.toBeNull();
    expectConflictContent(view);
    // The conflict view is a modal dialog, so the panel behind it is out of the accessibility tree until it closes.
    expect(within(panel()).getByRole('textbox', { name: /Comment/i, hidden: true }), 'the typed comment is kept behind the view').toHaveValue(COMMENT);
  });
});

describe('409 INVALID_TRANSITION', () => {
  const MESSAGE = 'This action is not allowed in the current state.';

  /** Another QA Lead closed the evaluation while the QA Lead typed: the server state changes, then refuses. */
  async function refused() {
    await dirtyClosePanel([
      () => {
        app.server.records.set(EVAL_ID, closedByLeadTwo());
        return failure(409, 'INVALID_TRANSITION', MESSAGE, { details: { status: 'closed', allowedFrom: ['submitted'] } });
      },
    ]);
    const reads = recordReads();
    await sendClose();
    return reads;
  }

  // @spec UI-PAGE-ERR-024
  it('refetches the evaluation', async () => {
    const readsBefore = await refused();
    expect(recordReads()).toBeGreaterThan(readsBefore);
  });

  // @spec UI-PAGE-ERR-025
  it('enters the preserved-text state with "{actor} {action} at {time}" from the refetched record\'s latest timeline entry', async () => {
    await refused();
    const text = bodyText();
    const sentence = new RegExp(`${escapeRegExp(CLOSE)} is no longer available: ${QA_LEAD_TWO.name} [^.]* at 11:55\\s*AM[^.]*\\.`);
    expect(text).toMatch(sentence);
    expect(text.match(sentence)[0]).not.toContain(MESSAGE);
    expect(preservedBlock(COMMENT), 'the typed comment in PreservedText').not.toBeNull();
    expect(closeSends()).toHaveLength(1);
  });
});

describe('403 NOT_CURRENT_OWNER', () => {
  async function refused() {
    await dirtyClosePanel([
      () => {
        app.server.records.set(EVAL_ID, reassignedToLeadTwo());
        return failure(403, 'NOT_CURRENT_OWNER', 'Another user now owns this stage.');
      },
    ]);
    const reads = recordReads();
    await sendClose();
    return reads;
  }

  // @spec UI-PAGE-ERR-026
  it('shows "{owner} now owns this stage." with the owner from the refetched record', async () => {
    await refused();
    expect(bodyText()).toContain(`${QA_LEAD_TWO.name} now owns this stage.`);
  });

  // @spec UI-PAGE-ERR-027
  it('refetches the evaluation and, with the decision gone, keeps the typed comment in the preserved-text state', async () => {
    const readsBefore = await refused();
    expect(recordReads()).toBeGreaterThan(readsBefore);
    expect(enabledButtonsNamed(CLOSE)).toHaveLength(0);
    expect(preservedBlock(COMMENT), 'the typed comment in PreservedText').not.toBeNull();
    expect(closeSends()).toHaveLength(1);
  });
});

describe('403 FORBIDDEN and 404 NOT_FOUND', () => {
  // @spec UI-PAGE-ERR-028, UI-PAGE-ERR-029
  it.each([
    ['FORBIDDEN', 403, 'You do not have access to this evaluation.'],
    ['NOT_FOUND', 404, 'Evaluation not found.'],
  ])('on %s keeps the user on the page with the record guard in the record column and the dirty panel in its preserved-text state', async (code, status, message) => {
    await dirtyClosePanel([
      () => {
        app.server.records.delete(EVAL_ID);
        return failure(status, code, message);
      },
    ]);
    await sendClose();

    expect(window.location.hash).toBe(HASH);
    expect(bodyText()).toContain(GUARD_MESSAGE);
    expect(mainRegion().querySelector('#summary'), 'the record column is replaced').toBeNull();
    expect(bodyText()).toContain(`${CLOSE} is no longer available: ${message}`);
    expect(preservedBlock(COMMENT), 'the typed comment in PreservedText').not.toBeNull();
    expect(guardDialog(), 'no forced navigation dialog').toBeNull();
  });
});
