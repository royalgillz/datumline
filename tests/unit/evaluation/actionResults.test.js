// Unit tests for the evaluation page's shared action result handler (build
// slice 4, sub-slice 4c, area C6): src/evaluation/actionResults.js, the one
// handler the More actions dialogs, the scoring form's sends and the later
// action panels share (decisions G86 and G97). The App-level half, the Delete
// draft and Restore dialogs showing each result, is dialog-errors.test.jsx.
//
// Staged under tests/_pending/unit/evaluation/; the 4c pre-flight moves it
// unchanged to tests/unit/evaluation/, so the imports below are relative to
// that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md (Results,
// Errors, and Conflicts: branch on `error.code` only, `error.message` as
// written, `details.requestId` for copy on every failure, and the rows for
// 2xx, VALIDATION_FAILED, DEFAULT_OWNER_INELIGIBLE, STALE_VERSION,
// INVALID_TRANSITION, NOT_CURRENT_OWNER, FORBIDDEN and NOT_FOUND; When an
// action disappears while the user is typing), the evaluation-workflow design
// (Endpoints: `{ baseVersion, ...inputs }`; the error table) and decisions
// G86, G91 and G97 in docs/research/slice4/decisions-4.md.
//
// Partial in slice 4: every ID cited here (the dialog and scoring-form
// halves; the action panels join in slices 5 and 6). The request ID
// of a failed action is UI-PAGE-ERR-047 (G91).
//
// Module contract under test (G86; the plan notes of 4c area C6):
//   handleActionResult(outcome, context) -> Promise<Readonly<Result>>
//     outcome  { data } for a 2xx (the response's `data`), or { error } for a
//              failure (an ApiError of src/data/api.js: code, status,
//              message, fields, details, requestId).
//     context  { evaluationId, action, bound, fieldPaths, dirty, refetch,
//              users, timeZone }
//              bound       the record the surface was bound to when it sent;
//              fieldPaths  the request paths the surface renders a field for;
//              dirty       true when the surface holds typed input;
//              refetch()   DATA's fresh read of the record, resolving to it;
//              users       the client directory ({ id, name, role, ... });
//              timeZone    the evaluation's display zone.
//     Result fields:
//       kind          one value per error code family (never from status or
//                     message); 'success' for a 2xx.
//       record        the record the surface binds to next: `data` on 2xx,
//                     `details.latest` on STALE_VERSION, the refetched record
//                     on INVALID_TRANSITION and NOT_CURRENT_OWNER, else null.
//       toast         the success toast naming the effect, else null.
//       clearForm, markClean   true on 2xx only.
//       pageMode      pageModeFor(data) on 2xx, else null.
//       message       error.message as written, else null.
//       requestId     error.requestId (details.requestId), else null.
//       fieldErrors   { [path]: message } for paths with a field (and
//                     `nextStageOwnerUserId` on DEFAULT_OWNER_INELIGIBLE).
//       generalErrors [{ path, message }] for paths with no field.
//       focusSummary  true when the surface moves focus to its error summary.
//       keepInputs    true on every failure.
//       showNextOwner true on DEFAULT_OWNER_INELIGIBLE.
//       conflict      on STALE_VERSION: { title, changedBy, changedAtIso,
//                     statusBefore, statusAfter, entries }, else null.
//       unavailable   "{action label} is no longer available: {reason}."
//                     when the surface enters the preserved-text state, else
//                     null.
//       ownerNotice   "{owner} now owns this stage." on NOT_CURRENT_OWNER.
//       guard         true when the record column shows the record guard.
//       navigate      false: an action result never forces navigation.
//       autoRetry     false: an action result is never resent by itself.
//   reviewLatest({ action, latest, inputs }) -> Readonly<{ record, allowed,
//     inputs, requires, minLength, baseVersion, newIntent, unavailable }>
//     the conflict dialog's Review latest: bind to `latest`, keep the inputs
//     and re-check them against the latest entry's `requires` when the
//     action is still allowed (the next send a new intent on
//     `latest.version`), otherwise the preserved-text state.
//
// `allowedActions` entries carry the server's shape `{ action, requires,
// minLength }` (evaluation-workflow design, computed read fields).
//
// Vitest project 'ui'. Test data only: every name and ID is fictional.

import { describe, expect, it, vi } from 'vitest';

import { ApiError } from '../../../src/data/api.js';
import { handleActionResult, reviewLatest } from '../../../src/evaluation/actionResults.js';
import { pageModeFor } from '../../../src/evaluation/pageMode.js';
import { userId } from '../../helpers/server/boot-fake-api.js';
import { activeAttemptOf, DIRECTORY, EVAL_ID, ownDraft, PEOPLE, storedAttempt, submittedForReview } from '../../helpers/ui/evaluation-projections.js';
import { userAttemptOwner } from '../../helpers/ui/work-item-fixtures.js';

const TIME_ZONE = 'America/New_York';
/** 11:55 AM EDT on Thursday 2026-10-08. */
const CHANGED_AT = '2026-10-08T15:55:00.000Z';
// userId(9): an ID outside DIRECTORY (userId(6) is the Ops Lead), so the name comes from the owner's snapshot.
const QAS_TWO = Object.freeze({ id: userId(9), name: 'Test QAS Two', role: 'qas' });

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

const CREATED = timelineEntry('created', '2026-10-01T17:00:00.000Z', PEOPLE.qas);
const SUBMITTED = timelineEntry('submitted', CHANGED_AT, PEOPLE.qas, { versionNumber: 1, statusAfter: 'submitted' });
const DELETED = timelineEntry('deleted', CHANGED_AT, PEOPLE.qas);

/** The QAS's draft as an Administrator reads it at version 7: Delete draft with a reason. */
function boundDraft(overrides = {}) {
  return ownDraft({ version: 7, allowedActions: [entry('deleteDraft', { reason: true }, 10)], timeline: [CREATED], ...overrides });
}

/** The same draft after the QAS deleted it at 11:55 AM EDT (version 8). */
function deletedByQas() {
  return ownDraft({
    version: 8,
    deleted: { atIso: CHANGED_AT, byUserId: PEOPLE.qas.id, reason: null },
    activeAttempt: null,
    allowedActions: [entry('restoreDraft')],
    updatedByUserId: PEOPLE.qas.id,
    updatedAtIso: CHANGED_AT,
    timeline: [CREATED, DELETED],
  });
}

/** The draft after a QA Lead reassigned its QAS stage to Test QAS Two: the QAS lost Delete draft. */
function reassignedToQasTwo({ allowedActions = [] } = {}) {
  const attempt = storedAttempt({ n: 1, stageType: 'qas_submission', owner: QAS_TWO });
  return ownDraft({
    version: 8,
    assignedQasUserId: QAS_TWO.id,
    slaAttempts: [attempt],
    activeAttempt: { ...activeAttemptOf(attempt), currentOwner: userAttemptOwner(QAS_TWO, 1) },
    allowedActions,
    updatedByUserId: PEOPLE.qa_lead.id,
    updatedAtIso: CHANGED_AT,
    timeline: [CREATED, timelineEntry('sla_reassigned', CHANGED_AT, PEOPLE.qa_lead, { stageType: 'qas_submission' })],
  });
}

function apiError(status, code, message, { fields = {}, details = {}, requestId = `req-${code.toLowerCase().replace(/_/g, '-')}` } = {}) {
  return new ApiError({ code, status, message, fields, details: { requestId, ...details } });
}

/** The context a dialog passes: the Administrator's Delete draft dialog with a Reason field. */
function context(overrides = {}) {
  return {
    evaluationId: EVAL_ID,
    action: 'deleteDraft',
    bound: boundDraft(),
    fieldPaths: ['reason'],
    dirty: true,
    refetch: vi.fn(() => Promise.resolve(boundDraft())),
    users: DIRECTORY,
    timeZone: TIME_ZONE,
    ...overrides,
  };
}

const CODES = Object.freeze([
  'VALIDATION_FAILED',
  'DEFAULT_OWNER_INELIGIBLE',
  'STALE_VERSION',
  'INVALID_TRANSITION',
  'NOT_CURRENT_OWNER',
  'FORBIDDEN',
  'NOT_FOUND',
]);

/** The details each code needs to be handled at all (STALE_VERSION carries the latest record). */
function detailsFor(code) {
  return code === 'STALE_VERSION' ? { latest: deletedByQas() } : {};
}

// ---------------------------------------------------------------------------

describe('branching and the server message', () => {
  // @spec UI-PAGE-ERR-001
  it.each(CODES)('handles %s by its code alone, whatever the status and the message say', async (code) => {
    const kinds = [];
    for (const [status, message] of [
      [409, 'The record changed: STALE_VERSION.'],
      [422, 'Check the highlighted fields.'],
      [403, 'You do not have access to this evaluation.'],
    ]) {
      const result = await handleActionResult({ error: apiError(status, code, message, { details: detailsFor(code) }) }, context());
      kinds.push(result.kind);
    }
    expect(new Set(kinds).size).toBe(1);
  });

  // @spec UI-PAGE-ERR-001
  it('gives every code the same handling it would give it under another status, and an unknown code none of the known handlings', async () => {
    const known = new Map();
    for (const code of CODES) {
      known.set(code, (await handleActionResult({ error: apiError(400, code, 'Request refused.', { details: detailsFor(code) }) }, context())).kind);
    }
    expect(new Set(known.values()).size, 'each known code has a handling of its own').toBeGreaterThanOrEqual(6);

    const unknown = [];
    for (const status of [403, 404, 409, 422]) {
      const refetch = vi.fn(() => Promise.resolve(boundDraft()));
      const result = await handleActionResult({ error: apiError(status, 'ARCHIVE_LOCKED', 'STALE_VERSION: this draft is archived.') }, context({ refetch }));
      unknown.push(result.kind);
      expect(refetch, 'an unknown code is not treated as INVALID_TRANSITION or NOT_CURRENT_OWNER').not.toHaveBeenCalled();
      expect(result.conflict, 'a message naming STALE_VERSION opens no conflict').toBeNull();
      expect(result.guard).toBe(false);
    }
    expect(new Set(unknown).size).toBe(1);
    expect([...known.values()]).not.toContain(unknown[0]);
  });

  // @spec UI-PAGE-ERR-001
  it('gives an unlisted code one kind whatever the status, a 5xx or no status included', async () => {
    const kinds = [];
    for (const status of [0, 400, 409, 500, 502, 503]) {
      const result = await handleActionResult({ error: apiError(status, 'ARCHIVE_LOCKED', 'This draft is archived.') }, context());
      kinds.push(result.kind);
      expect(result.message).toBe('This draft is archived.');
      expect(result.keepInputs).toBe(true);
    }
    expect(new Set(kinds).size, `kinds by status: ${kinds.join(', ')}`).toBe(1);
    expect(kinds[0]).toBe('other');
  });

  // @spec UI-PAGE-ERR-002, UI-PAGE-ERR-047
  it.each(CODES)('keeps the %s message as written and offers its request ID', async (code) => {
    const message = `Server text for ${code}: kept "as is", with its punctuation…`;
    const result = await handleActionResult(
      { error: apiError(409, code, message, { details: detailsFor(code), requestId: `req-${code}` }) },
      context({ refetch: vi.fn(() => Promise.resolve(deletedByQas())) }),
    );
    expect(result.message).toBe(message);
    expect(result.requestId).toBe(`req-${code}`);
  });

  // @spec UI-PAGE-ERR-047
  it('reads the request ID from details when the error carries it only there', async () => {
    const error = new ApiError({ code: 'VALIDATION_FAILED', status: 422, message: 'Check the highlighted fields.', fields: { reason: 'Too short.' }, details: { requestId: 'req-only-in-details' } });
    const result = await handleActionResult({ error }, context());
    expect(result.requestId).toBe('req-only-in-details');
  });
});

describe('a 2xx result', () => {
  // @spec UI-PAGE-ERR-004
  it('binds the surface to the response data, as given', async () => {
    const data = deletedByQas();
    const refetch = vi.fn();
    const result = await handleActionResult({ data }, context({ refetch }));
    expect(result.kind).toBe('success');
    expect(result.record).toBe(data);
    expect(refetch, 'the response is the new record; no read is needed').not.toHaveBeenCalled();
  });

  // @spec UI-PAGE-ERR-005
  it.each([
    ['deleteDraft', /EV-1034.*deleted/i],
    ['restoreDraft', /EV-1034.*restored/i],
  ])('shows a success toast naming the effect of %s', async (action, effect) => {
    const result = await handleActionResult({ data: action === 'deleteDraft' ? deletedByQas() : boundDraft({ version: 9 }) }, context({ action }));
    expect(result.toast).toMatch(effect);
  });

  // @spec UI-PAGE-ERR-006
  it('clears the sending surface and marks its form clean', async () => {
    const result = await handleActionResult({ data: deletedByQas() }, context());
    expect(result.clearForm).toBe(true);
    expect(result.markClean).toBe(true);
    expect(result.keepInputs).toBe(false);
    expect(result.unavailable).toBeNull();
  });

  // @spec UI-PAGE-ERR-007
  it.each([
    ['a deleted draft', deletedByQas],
    ['a draft the reader may score', () => ownDraft({ version: 9, allowedActions: [entry('update'), entry('submit'), entry('deleteDraft')] })],
    ['a submitted record awaiting review', () => submittedForReview({ version: 9, allowedActions: [entry('closeNotEscalated'), entry('returnForRework')] })],
  ])('applies pageModeFor to the new record (%s)', async (_name, build) => {
    const data = build();
    const result = await handleActionResult({ data }, context());
    expect(result.pageMode).toBe(pageModeFor(data));
  });

  // @spec UI-PAGE-ERR-007
  it('gives no page mode for a failure, so the page keeps its mode', async () => {
    const result = await handleActionResult({ error: apiError(422, 'VALIDATION_FAILED', 'Check the highlighted fields.', { fields: { reason: 'Too short.' } }) }, context());
    expect(result.pageMode).toBeNull();
    expect(result.clearForm).toBe(false);
    expect(result.markClean).toBe(false);
  });
});

describe('422 VALIDATION_FAILED', () => {
  const fields = {
    reason: 'Give a reason of at least 10 characters.',
    'content.overallComment': 'The overall comment cannot be empty.',
  };
  const validation = () => apiError(422, 'VALIDATION_FAILED', 'Check the highlighted fields.', { fields });

  // @spec UI-PAGE-ERR-008
  it('puts each message at the field its path names', async () => {
    const result = await handleActionResult({ error: validation() }, context());
    expect(result.kind).not.toBe('success');
    expect(result.fieldErrors).toEqual({ reason: fields.reason });
  });

  // @spec UI-PAGE-ERR-009, UI-PAGE-ERR-010
  it('asks for the error summary and moves focus to it', async () => {
    const result = await handleActionResult({ error: validation() }, context());
    expect(result.focusSummary).toBe(true);
  });

  // @spec UI-PAGE-ERR-011
  it('lists a path with no field in the surface as a general error, keeping the path', async () => {
    const result = await handleActionResult({ error: validation() }, context());
    expect(result.generalErrors).toEqual([{ path: 'content.overallComment', message: fields['content.overallComment'] }]);
    expect(result.fieldErrors).not.toHaveProperty('content.overallComment');
  });

  // @spec UI-PAGE-ERR-011
  it('lists every path as a general error when the surface renders none of them', async () => {
    const result = await handleActionResult({ error: validation() }, context({ fieldPaths: [] }));
    expect(result.fieldErrors).toEqual({});
    expect(result.generalErrors.map((g) => g.path).sort()).toEqual(['content.overallComment', 'reason']);
  });

  // @spec UI-PAGE-ERR-012
  it('keeps every typed value and leaves the form dirty', async () => {
    const result = await handleActionResult({ error: validation() }, context());
    expect(result.keepInputs).toBe(true);
    expect(result.clearForm).toBe(false);
    expect(result.markClean).toBe(false);
    expect(result.unavailable).toBeNull();
  });
});

describe('422 DEFAULT_OWNER_INELIGIBLE', () => {
  // @spec UI-PAGE-ERR-015
  it('shows the next-owner field with the message from fields.nextStageOwnerUserId, even though it was not shown before', async () => {
    const message = 'Test QAS Former is no longer eligible. Choose who takes this draft.';
    const error = apiError(422, 'DEFAULT_OWNER_INELIGIBLE', 'Choose a new owner to restore this draft.', {
      fields: { nextStageOwnerUserId: message },
      details: { stageType: 'qas_submission', defaultOwnerUserId: DIRECTORY.at(-1).id, reason: 'inactive' },
    });
    const result = await handleActionResult({ error }, context({ action: 'restoreDraft', fieldPaths: [] }));
    expect(result.showNextOwner).toBe(true);
    expect(result.fieldErrors).toEqual({ nextStageOwnerUserId: message });
    expect(result.generalErrors).toEqual([]);
    expect(result.keepInputs).toBe(true);
  });

  // @spec UI-PAGE-ERR-015
  it('does not show the next-owner field for any other failure', async () => {
    for (const code of CODES.filter((c) => c !== 'DEFAULT_OWNER_INELIGIBLE')) {
      const result = await handleActionResult({ error: apiError(409, code, 'Refused.', { details: detailsFor(code) }) }, context({ action: 'restoreDraft' }));
      expect(result.showNextOwner, code).toBe(false);
    }
  });
});

describe('409 STALE_VERSION', () => {
  /** The draft the QAS submitted at 11:55 AM EDT while the Administrator was deleting it. */
  const submittedMeanwhile = () =>
    submittedForReview({
      version: 8,
      updatedByUserId: PEOPLE.qas.id,
      updatedAtIso: CHANGED_AT,
      allowedActions: [],
      timeline: [CREATED, SUBMITTED],
    });

  // @spec UI-PAGE-ERR-016
  it('opens the conflict view titled "{ID} changed while you were working" with who, when, the status before and after and the entries since the base version', async () => {
    const latest = submittedMeanwhile();
    const result = await handleActionResult({ error: apiError(409, 'STALE_VERSION', 'This evaluation changed.', { details: { latest } }) }, context());
    expect(result.conflict).toEqual({
      title: `${EVAL_ID} changed while you were working`,
      changedBy: PEOPLE.qas.name,
      changedAtIso: CHANGED_AT,
      statusBefore: 'draft',
      statusAfter: 'submitted',
      entries: [SUBMITTED],
    });
  });

  // @spec UI-PAGE-ERR-016, UI-PAGE-ERR-048
  it('binds to details.latest when its own read fails or returns an older version', async () => {
    const latest = submittedMeanwhile();
    for (const refetch of [vi.fn(async () => null), vi.fn(async () => ({ ...latest, version: latest.version - 1 })), vi.fn(async () => Promise.reject(new Error('offline')))]) {
      const result = await handleActionResult({ error: apiError(409, 'STALE_VERSION', 'This evaluation changed.', { details: { latest } }) }, context({ refetch }));
      expect(result.record).toBe(latest);
      expect(refetch).toHaveBeenCalledTimes(1);
      expect(result.keepInputs).toBe(true);
    }
  });

  // @spec UI-PAGE-ERR-048
  it('binds to its own read of the record when that read is not older than details.latest, since details.latest carries no allowedActions or timeline', async () => {
    const decorated = submittedMeanwhile();
    const { allowedActions: _actions, timeline: _timeline, ...projected } = decorated;
    const refetch = vi.fn(async () => decorated);
    const result = await handleActionResult({ error: apiError(409, 'STALE_VERSION', 'This evaluation changed.', { details: { latest: projected } }) }, context({ refetch }));
    expect(refetch).toHaveBeenCalledTimes(1);
    expect(result.record).toBe(decorated);
    expect(result.conflict.entries).toEqual([SUBMITTED]);
    expect(result.keepInputs).toBe(true);
  });

  // @spec UI-PAGE-ERR-023
  it('never retries by itself', async () => {
    const result = await handleActionResult({ error: apiError(409, 'STALE_VERSION', 'This evaluation changed.', { details: { latest: submittedMeanwhile() } }) }, context());
    expect(result.autoRetry).toBe(false);
  });

  // @spec UI-PAGE-ERR-018, UI-PAGE-ERR-019, UI-PAGE-ERR-020
  it('on Review latest with the action still allowed keeps the inputs, re-checks them against the latest requires and sends a new intent on the latest version', () => {
    const latestEntry = entry('deleteDraft', { reason: true, breach: true }, 10);
    const latest = boundDraft({ version: 8, allowedActions: [latestEntry] });
    const inputs = { reason: 'Created twice for the same call by mistake.' };

    const next = reviewLatest({ action: 'deleteDraft', latest, inputs });

    expect(next.record).toBe(latest);
    expect(next.allowed).toBe(true);
    expect(next.inputs).toEqual(inputs);
    expect(next.requires).toEqual(latestEntry.requires);
    expect(next.minLength).toBe(10);
    expect(next.baseVersion).toBe(8);
    expect(next.newIntent).toBe(true);
    expect(next.unavailable).toBeNull();
  });

  // @spec UI-PAGE-ERR-021
  it('on Review latest with the action no longer allowed enters the preserved-text state with the inputs', () => {
    const latest = deletedByQas();
    const inputs = { reason: 'Created twice for the same call by mistake.' };

    const next = reviewLatest({ action: 'deleteDraft', latest, inputs });

    expect(next.record).toBe(latest);
    expect(next.allowed).toBe(false);
    expect(next.inputs).toEqual(inputs);
    expect(next.unavailable).toMatch(/^Delete draft is no longer available: .+\.$/);
  });
});

describe('409 INVALID_TRANSITION', () => {
  const error = () => apiError(409, 'INVALID_TRANSITION', 'This action is not allowed in the current state.', { details: { deleted: true, allowedFrom: ['draft'] } });

  // @spec UI-PAGE-ERR-024
  it('refetches the evaluation once and binds to the refetched record', async () => {
    const refetched = deletedByQas();
    const refetch = vi.fn(() => Promise.resolve(refetched));
    const result = await handleActionResult({ error: error() }, context({ refetch }));
    expect(refetch).toHaveBeenCalledTimes(1);
    expect(result.record).toBe(refetched);
  });

  // @spec UI-PAGE-ERR-025
  it('enters the preserved-text state with "{actor} {action} at {time}" from the refetched record\'s latest timeline entry, not the server message', async () => {
    const result = await handleActionResult({ error: error() }, context({ refetch: vi.fn(() => Promise.resolve(deletedByQas())) }));
    expect(result.keepInputs).toBe(true);
    expect(result.unavailable).toMatch(new RegExp(`^Delete draft is no longer available: ${PEOPLE.qas.name} .+ at 11:55\\s*AM( EDT)?\\.$`));
    expect(result.unavailable).not.toContain('This action is not allowed in the current state.');
    expect(result.autoRetry).toBe(false);
  });
});

describe('403 NOT_CURRENT_OWNER', () => {
  const error = () => apiError(403, 'NOT_CURRENT_OWNER', 'Another user now owns this stage.');

  // @spec UI-PAGE-ERR-026
  it('shows "{owner} now owns this stage." with the owner from the refetched record\'s activeAttempt.currentOwner', async () => {
    const result = await handleActionResult({ error: error() }, context({ refetch: vi.fn(() => Promise.resolve(reassignedToQasTwo())) }));
    expect(result.ownerNotice).toBe('Test QAS Two now owns this stage.');
  });

  // @spec UI-PAGE-ERR-027
  it('refetches the evaluation and enters the preserved-text state when the action is gone', async () => {
    const refetched = reassignedToQasTwo();
    const refetch = vi.fn(() => Promise.resolve(refetched));
    const result = await handleActionResult({ error: error() }, context({ refetch }));
    expect(refetch).toHaveBeenCalledTimes(1);
    expect(result.record).toBe(refetched);
    expect(result.unavailable).toMatch(/^Delete draft is no longer available: .+\.$/);
    expect(result.keepInputs).toBe(true);
  });

  // @spec UI-PAGE-ERR-027
  it('keeps the surface as it is when the refetched record still allows the action', async () => {
    const result = await handleActionResult(
      { error: error() },
      context({ refetch: vi.fn(() => Promise.resolve(reassignedToQasTwo({ allowedActions: [entry('deleteDraft', { reason: true }, 10)] }))) }),
    );
    expect(result.unavailable).toBeNull();
    expect(result.keepInputs).toBe(true);
  });
});

describe('403 FORBIDDEN and 404 NOT_FOUND', () => {
  const failures = [
    ['FORBIDDEN', 403, 'You do not have access to this evaluation.'],
    ['NOT_FOUND', 404, 'Evaluation not found.'],
  ];

  // @spec UI-PAGE-ERR-028
  it.each(failures)('on %s keeps the user on the page with the record guard in the record column, without a forced navigation', async (code, status, message) => {
    const refetch = vi.fn();
    const result = await handleActionResult({ error: apiError(status, code, message) }, context({ refetch }));
    expect(result.guard).toBe(true);
    expect(result.navigate).toBe(false);
    expect(result.autoRetry).toBe(false);
  });

  // @spec UI-PAGE-ERR-028, UI-PAGE-ERR-029
  it.each(failures)('on %s puts a dirty surface in the preserved-text state', async (code, status, message) => {
    const result = await handleActionResult({ error: apiError(status, code, message) }, context({ dirty: true }));
    expect(result.keepInputs).toBe(true);
    expect(result.unavailable).toBe(`Delete draft is no longer available: ${message}`.replace(/\.?$/, '.'));
  });

  // @spec UI-PAGE-ERR-029
  it.each(failures)('on %s gives a clean surface no preserved-text block', async (code, status, message) => {
    const result = await handleActionResult({ error: apiError(status, code, message) }, context({ dirty: false }));
    expect(result.guard).toBe(true);
    expect(result.unavailable).toBeNull();
  });
});

describe('422 BREACH_DOCUMENTATION_REQUIRED', () => {
  // @spec UI-PAGE-ERR-013, UI-PAGE-ERR-014
  it('puts the breach messages at the breach fields and the other field messages at theirs, keeping every typed value', async () => {
    const fields = {
      breach: 'This stage passed its deadline. Choose a breach category and explain the delay to continue.',
      'breach.explanation': 'Explain the delay in at least 10 characters.',
      reason: 'Give a reason of at least 10 characters.',
      'content.overallComment': 'The overall comment cannot be empty.',
    };
    const error = apiError(422, 'BREACH_DOCUMENTATION_REQUIRED', fields.breach, { fields, details: { categories: [] } });
    const result = await handleActionResult({ error }, context());
    expect(result.kind).toBe('breach');
    expect(result.fieldErrors).toEqual({ breach: fields.breach, 'breach.explanation': fields['breach.explanation'], reason: fields.reason });
    expect(result.generalErrors).toEqual([{ path: 'content.overallComment', message: fields['content.overallComment'] }]);
    expect(result.keepInputs).toBe(true);
    expect(result.clearForm).toBe(false);
  });
});

describe('the kind each code family gets', () => {
  // @spec UI-PAGE-ERR-001
  it.each([
    ['UNAUTHENTICATED', 401, 'unauthenticated'],
    ['SESSION_USER_CHANGED', 409, 'user_changed'],
    ['STORE_BUSY', 503, 'retryable'],
    ['STORE_WRITE_FAILED', 503, 'retryable'],
    ['REQUEST_IN_PROGRESS', 409, 'retryable'],
    ['NETWORK_ERROR', 0, 'retryable'],
    ['REQUEST_TIMEOUT', 0, 'retryable'],
    ['STORE_UNAVAILABLE', 503, 'store_unavailable'],
    ['IDEMPOTENCY_CONFLICT', 409, 'idempotency_conflict'],
    ['INTEGRITY_VIOLATION', 500, 'server_error'],
    ['INTERNAL_ERROR', 500, 'server_error'],
  ])('gives %s the kind %s, keeps the inputs and never resends', async (code, status, kind) => {
    const refetch = vi.fn();
    const result = await handleActionResult({ error: apiError(status, code, 'Something failed.') }, context({ refetch }));
    expect(result.kind).toBe(kind);
    expect(result.keepInputs).toBe(true);
    expect(result.autoRetry).toBe(false);
    expect(refetch).not.toHaveBeenCalled();
  });
});
