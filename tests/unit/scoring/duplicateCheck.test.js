// Unit tests for the scoring form's early duplicate check,
// src/scoring/duplicateCheck.js (sub-slice 4b, area B3): once the form holds
// a program, a Care Navigator, a non-empty MRN and an encounter date and time
// within its bounds, and 800 ms have passed since the last change to any of
// those four fields, the check calls submitPreview (reused from 4a A1) with
// the form's content; at most one check is in flight, a key change during the
// flight sends one more check for the latest key after it settles, a response
// for a key the form no longer holds is ignored, a key change or an
// incomplete key removes the warning, and a failed check is not repeated
// until the key changes. The check collects nothing and sends no write.
//
// Staged under tests/_pending/unit/scoring/; the 4b pre-flight moves it
// unchanged to tests/unit/scoring/, so the imports below are relative to that
// final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/scoring-form/scoring-form-design.md (Call Details,
// Early duplicate check),
// docs/intent/evaluation-workflow/evaluation-workflow-design.md
// (Pre-submission review: the request `{ evaluationId?, programCode?,
// contentPatch? }` and `duplicateMatches: [{ id, status, mrnMasked,
// qasNameSnapshot, canOpen }]`, computed whenever the duplicate key is
// complete; Early duplicate check; `submitPreview` refuses `activeSeconds`)
// and docs/research/slice4/decisions-4.md G78 (duplicateCheck.js in the
// scoring-form Module Map).
//
// Module contract under test (the build follows it):
//   createDuplicateCheck({ preview, onChange }) -> check
//     preview(request)  sends POST /api/evaluations/queries/submitPreview with
//                       `request` as the body and resolves with the response
//                       `data` (rejects when the request fails);
//     onChange(state)   called after every change of the check's state.
//   check.update(input) is called with the form's current values on every
//     render; input is
//       { active,          false while the review step is open or the page
//                          is not in score mode and not a new form,
//         evaluationId,    null while the evaluation has not been created,
//         programCode, careNavigatorId, mrn, encounterLocal,
//         encounterValid,  true when encounterLocal is within its bounds,
//         contentPatch }   the whole content for a form not yet created,
//                          the unsaved patch for one that exists.
//   check.getState() -> { matches, failed }
//     matches  the duplicateMatches of the latest check for the current
//              key ([] while none responded for it);
//     failed   true when the latest check for the current key failed.
//   check.dispose() cancels the pending timer; later responses are ignored.
//
// Test data only: every MRN, name and ID is fictional.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createDuplicateCheck } from '../../../src/scoring/duplicateCheck.js';

const DELAY = 800;

const MATCH = Object.freeze({ id: 'EV-1031', status: 'draft', mrnMasked: '•••• 7781', qasNameSnapshot: 'A. Diaz', canOpen: true });
const OTHER_MATCH = Object.freeze({ id: 'EV-1052', status: 'closed', mrnMasked: '•••• 7790', qasNameSnapshot: 'B. Okafor', canOpen: false });

/** A complete key on a form not yet created. */
function newForm(overrides = {}) {
  const fields = {
    programCode: 'HAVEN',
    careNavigatorId: 'CN-01JA4M3Z8K0000000000000401',
    mrn: 'TST-0042-7781',
    encounterLocal: '2026-10-08T09:30',
    ...overrides,
  };
  return {
    active: true,
    evaluationId: null,
    encounterValid: true,
    ...fields,
    contentPatch: {
      careNavigatorId: fields.careNavigatorId,
      mrn: fields.mrn,
      encounterTypeId: null,
      encounterLocal: fields.encounterLocal,
      sourceReference: null,
      results: {},
      flags: {},
      overallComment: null,
    },
    ...overrides,
  };
}

/** A complete key on an evaluation that exists, with an unsaved MRN change. */
function draftForm(overrides = {}) {
  const mrn = overrides.mrn ?? 'TST-0042-7790';
  return {
    active: true,
    evaluationId: 'EV-1034',
    programCode: 'HAVEN',
    careNavigatorId: 'CN-01JA4M3Z8K0000000000000401',
    mrn,
    encounterLocal: '2026-10-02T09:30',
    encounterValid: true,
    contentPatch: { mrn },
    ...overrides,
  };
}

/** A preview double whose calls the test settles one by one. */
function controlledPreview() {
  const calls = [];
  const preview = vi.fn(
    (request) =>
      new Promise((resolve, reject) => {
        calls.push({ request, resolve, reject });
      }),
  );
  return { preview, calls };
}

/** The submitPreview `data` with these duplicate matches. */
function previewData(matches = [], evaluationId = null) {
  return {
    evaluationId,
    version: null,
    completion: { rated: 0, total: 3 },
    score: null,
    scoreClassification: null,
    effectiveSeverity: null,
    flags: [],
    fields: { 'content.results': 'Rate at least one rubric.' },
    duplicateMatches: matches,
    breachRequirement: null,
    attempt: null,
    configRevision: 'cfg-5b2d90e4a17c3f68',
    rework: null,
    canSubmit: false,
  };
}

async function advance(ms) {
  await vi.advanceTimersByTimeAsync(ms);
}

/** Let settled promises run their reactions without moving the clock. */
async function flush() {
  for (let i = 0; i < 5; i += 1) await vi.advanceTimersByTimeAsync(0);
}

let check = null;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-10-08T16:00:00.000Z'));
});

afterEach(() => {
  check?.dispose();
  check = null;
  vi.useRealTimers();
});

describe('when the early duplicate check runs', () => {
  // @spec UI-SCORE-DUP-001, EVAL-DUP-007
  it('calls submitPreview once, 800 ms after the last change to a key field, not before', async () => {
    const { preview } = controlledPreview();
    check = createDuplicateCheck({ preview, onChange: vi.fn() });

    check.update(newForm({ mrn: 'TST-0042-778' }));
    await advance(500);
    check.update(newForm());
    await advance(DELAY - 1);
    expect(preview).not.toHaveBeenCalled();

    await advance(1);
    expect(preview).toHaveBeenCalledTimes(1);
  });

  // @spec UI-SCORE-DUP-001, EVAL-DUP-007
  it('sends { programCode, contentPatch } with the whole content for a form not yet created', async () => {
    const { preview } = controlledPreview();
    check = createDuplicateCheck({ preview, onChange: vi.fn() });
    const form = newForm();

    check.update(form);
    await advance(DELAY);

    expect(preview).toHaveBeenCalledTimes(1);
    const request = preview.mock.calls[0][0];
    expect(Object.keys(request).sort()).toEqual(['contentPatch', 'programCode']);
    expect(request.programCode).toBe('HAVEN');
    expect(request.contentPatch).toEqual(form.contentPatch);
  });

  // @spec UI-SCORE-DUP-001, EVAL-DUP-007
  it('sends { evaluationId, contentPatch } with the unsaved patch once the evaluation exists', async () => {
    const { preview } = controlledPreview();
    check = createDuplicateCheck({ preview, onChange: vi.fn() });

    check.update(draftForm());
    await advance(DELAY);

    expect(preview).toHaveBeenCalledTimes(1);
    const request = preview.mock.calls[0][0];
    expect(Object.keys(request).sort()).toEqual(['contentPatch', 'evaluationId']);
    expect(request).toEqual({ evaluationId: 'EV-1034', contentPatch: { mrn: 'TST-0042-7790' } });
  });

  // @spec UI-SCORE-DUP-001, UI-SCORE-CALL-013
  it.each([
    ['no program', { programCode: null }],
    ['no Care Navigator', { careNavigatorId: null }],
    ['an empty MRN', { mrn: '' }],
    ['no encounter date and time', { encounterLocal: null, encounterValid: false }],
    ['an encounter outside its bounds', { encounterLocal: '2062-10-07T10:15', encounterValid: false }],
  ])('sends nothing while the key has %s', async (_label, overrides) => {
    const { preview } = controlledPreview();
    check = createDuplicateCheck({ preview, onChange: vi.fn() });

    check.update(newForm(overrides));
    await advance(DELAY * 5);

    expect(preview).not.toHaveBeenCalled();
  });

  // @spec UI-SCORE-DUP-001
  it('sends nothing while the form is not active (the review step is open)', async () => {
    const { preview } = controlledPreview();
    check = createDuplicateCheck({ preview, onChange: vi.fn() });

    check.update(newForm({ active: false }));
    await advance(DELAY * 5);

    expect(preview).not.toHaveBeenCalled();
  });

  // @spec UI-SCORE-DUP-001, EVAL-DUP-007
  it('does not check again when the form re-renders or changes a field outside the key', async () => {
    const { preview, calls } = controlledPreview();
    check = createDuplicateCheck({ preview, onChange: vi.fn() });

    check.update(newForm());
    await advance(DELAY);
    expect(preview).toHaveBeenCalledTimes(1);
    calls[0].resolve(previewData([]));
    await flush();

    for (let i = 0; i < 5; i += 1) {
      check.update(newForm());
      check.update({ ...newForm(), contentPatch: { ...newForm().contentPatch, overallComment: `Comment ${i}` } });
      await advance(DELAY);
    }
    expect(preview).toHaveBeenCalledTimes(1);
  });

  // @spec UI-SCORE-DUP-008
  it('never puts activeSeconds in its request and calls nothing but the preview', async () => {
    const { preview } = controlledPreview();
    const onChange = vi.fn();
    check = createDuplicateCheck({ preview, onChange });

    check.update(newForm());
    await advance(DELAY);
    check.update(draftForm());
    await advance(DELAY);

    expect(preview.mock.calls.length).toBeGreaterThan(0);
    for (const [request] of preview.mock.calls) {
      expect(JSON.stringify(request)).not.toContain('activeSeconds');
    }
  });
});

describe('one check at a time', () => {
  // @spec UI-SCORE-DUP-002, EVAL-DUP-007
  it('sends no second check while one is in flight, then one check for the latest key after it settles', async () => {
    const { preview, calls } = controlledPreview();
    check = createDuplicateCheck({ preview, onChange: vi.fn() });

    check.update(newForm({ mrn: 'TST-0042-7781' }));
    await advance(DELAY);
    expect(preview).toHaveBeenCalledTimes(1);

    // Two key changes while the first check is in flight; the pause runs out for both.
    check.update(newForm({ mrn: 'TST-0042-7782' }));
    await advance(DELAY);
    check.update(newForm({ mrn: 'TST-0042-7783' }));
    await advance(DELAY * 3);
    expect(preview).toHaveBeenCalledTimes(1);

    calls[0].resolve(previewData([MATCH]));
    await flush();
    await advance(DELAY);

    expect(preview).toHaveBeenCalledTimes(2);
    expect(preview.mock.calls[1][0].contentPatch.mrn).toBe('TST-0042-7783');
  });

  // @spec UI-SCORE-DUP-002
  it('sends the follow-up check after a failed in-flight check too', async () => {
    const { preview, calls } = controlledPreview();
    check = createDuplicateCheck({ preview, onChange: vi.fn() });

    check.update(draftForm({ mrn: 'TST-0042-7790', contentPatch: { mrn: 'TST-0042-7790' } }));
    await advance(DELAY);
    check.update(draftForm({ mrn: 'TST-0042-7791', contentPatch: { mrn: 'TST-0042-7791' } }));
    await advance(DELAY);
    expect(preview).toHaveBeenCalledTimes(1);

    calls[0].reject(new Error('Failed to fetch'));
    await flush();
    await advance(DELAY);

    expect(preview).toHaveBeenCalledTimes(2);
    expect(preview.mock.calls[1][0]).toEqual({ evaluationId: 'EV-1034', contentPatch: { mrn: 'TST-0042-7791' } });
  });
});

describe('responses and the warning state', () => {
  // @spec UI-SCORE-DUP-004, EVAL-DUP-008
  it('holds the duplicateMatches of the latest check for the current key', async () => {
    const { preview, calls } = controlledPreview();
    const onChange = vi.fn();
    check = createDuplicateCheck({ preview, onChange });

    check.update(newForm());
    await advance(DELAY);
    calls[0].resolve(previewData([MATCH, OTHER_MATCH]));
    await flush();

    expect(check.getState().matches).toEqual([MATCH, OTHER_MATCH]);
    expect(check.getState().failed).toBe(false);
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ matches: [MATCH, OTHER_MATCH] }));
  });

  // @spec UI-SCORE-DUP-003, EVAL-DUP-007
  it('ignores a response for a key the form no longer holds', async () => {
    const { preview, calls } = controlledPreview();
    check = createDuplicateCheck({ preview, onChange: vi.fn() });

    check.update(newForm({ mrn: 'TST-0042-7781' }));
    await advance(DELAY);
    check.update(newForm({ mrn: 'TST-0042-9999' }));

    calls[0].resolve(previewData([MATCH]));
    await flush();
    expect(check.getState().matches).toEqual([]);

    await advance(DELAY);
    expect(preview).toHaveBeenCalledTimes(2);
    calls[1].resolve(previewData([]));
    await flush();
    expect(check.getState().matches).toEqual([]);
  });

  // @spec UI-SCORE-DUP-003
  it('ignores a failure for a key the form no longer holds', async () => {
    const { preview, calls } = controlledPreview();
    check = createDuplicateCheck({ preview, onChange: vi.fn() });

    check.update(newForm({ mrn: 'TST-0042-7781' }));
    await advance(DELAY);
    check.update(newForm({ mrn: 'TST-0042-9999' }));

    calls[0].reject(new Error('Internal error'));
    await flush();

    expect(check.getState().failed).toBe(false);
  });

  // @spec UI-SCORE-DUP-006
  it('removes the warning as soon as the key changes, until a check for the new key responds', async () => {
    const { preview, calls } = controlledPreview();
    check = createDuplicateCheck({ preview, onChange: vi.fn() });

    check.update(newForm({ mrn: 'TST-0042-7781' }));
    await advance(DELAY);
    calls[0].resolve(previewData([MATCH]));
    await flush();
    expect(check.getState().matches).toEqual([MATCH]);

    check.update(newForm({ mrn: 'TST-0042-7790' }));
    expect(check.getState().matches).toEqual([]);

    await advance(DELAY);
    expect(check.getState().matches).toEqual([]);
    calls[1].resolve(previewData([OTHER_MATCH]));
    await flush();
    expect(check.getState().matches).toEqual([OTHER_MATCH]);
  });

  // @spec UI-SCORE-DUP-006
  it('removes the warning and the note when the key becomes incomplete', async () => {
    const { preview, calls } = controlledPreview();
    check = createDuplicateCheck({ preview, onChange: vi.fn() });

    check.update(newForm());
    await advance(DELAY);
    calls[0].resolve(previewData([MATCH]));
    await flush();
    check.update(newForm({ mrn: '' }));
    expect(check.getState()).toEqual(expect.objectContaining({ matches: [], failed: false }));

    check.update(newForm({ mrn: 'TST-0042-7790' }));
    await advance(DELAY);
    calls[1].reject(new Error('Internal error'));
    await flush();
    expect(check.getState().failed).toBe(true);

    check.update(newForm({ encounterLocal: '2062-10-07T10:15', encounterValid: false, mrn: 'TST-0042-7790' }));
    expect(check.getState()).toEqual(expect.objectContaining({ matches: [], failed: false }));
  });
});

describe('a failed check', () => {
  // @spec UI-SCORE-DUP-007
  it('marks the check failed and does not repeat it until the key changes', async () => {
    const { preview, calls } = controlledPreview();
    check = createDuplicateCheck({ preview, onChange: vi.fn() });

    check.update(newForm());
    await advance(DELAY);
    calls[0].reject(new Error('Internal error'));
    await flush();

    expect(check.getState()).toEqual(expect.objectContaining({ matches: [], failed: true }));

    // Time passes and the form re-renders with the same key and other edits: no retry.
    for (let i = 0; i < 3; i += 1) {
      check.update({ ...newForm(), contentPatch: { ...newForm().contentPatch, overallComment: `Edit ${i}` } });
      await advance(DELAY * 4);
    }
    expect(preview).toHaveBeenCalledTimes(1);
    expect(check.getState().failed).toBe(true);

    // A key change clears the failure and checks the new key.
    check.update(newForm({ mrn: 'TST-0042-7790' }));
    expect(check.getState().failed).toBe(false);
    await advance(DELAY);
    expect(preview).toHaveBeenCalledTimes(2);
    calls[1].resolve(previewData([]));
    await flush();
    expect(check.getState()).toEqual(expect.objectContaining({ matches: [], failed: false }));
  });
});

describe('disposal', () => {
  // @spec UI-SCORE-DUP-001
  it('sends nothing after dispose and ignores a response that arrives later', async () => {
    const { preview, calls } = controlledPreview();
    const onChange = vi.fn();
    check = createDuplicateCheck({ preview, onChange });

    check.update(newForm());
    await advance(DELAY);
    check.update(newForm({ mrn: 'TST-0042-7790' }));
    check.dispose();
    onChange.mockClear();

    calls[0].resolve(previewData([MATCH]));
    await flush();
    await advance(DELAY * 3);

    expect(preview).toHaveBeenCalledTimes(1);
    expect(onChange).not.toHaveBeenCalled();
    check = null;
  });
});

describe('the review step', () => {
  // @spec UI-SCORE-DUP-001, UI-SCORE-DUP-010
  it('keeps the warning while inactive and checks a key it never checked 800 ms after the form is active again', async () => {
    const { preview, calls } = controlledPreview();
    check = createDuplicateCheck({ preview, onChange: vi.fn() });

    check.update(newForm());
    await advance(DELAY);
    calls[0].resolve(previewData([MATCH]));
    await flush();

    // The review step opens: nothing is sent and the warning stays.
    check.update(newForm({ active: false }));
    await advance(DELAY * 3);
    expect(preview).toHaveBeenCalledTimes(1);
    expect(check.getState().matches).toEqual([MATCH]);

    // Back to the form with the same key: no second check.
    check.update(newForm());
    await advance(DELAY * 3);
    expect(preview).toHaveBeenCalledTimes(1);

    // A key typed in just before the review step opened is checked once the form is active again.
    check.update(newForm({ mrn: 'TST-0042-7790' }));
    check.update(newForm({ mrn: 'TST-0042-7790', active: false }));
    await advance(DELAY * 3);
    expect(preview).toHaveBeenCalledTimes(1);
    check.update(newForm({ mrn: 'TST-0042-7790' }));
    await advance(DELAY - 1);
    expect(preview).toHaveBeenCalledTimes(1);
    await advance(1);
    expect(preview).toHaveBeenCalledTimes(2);
    expect(preview.mock.calls[1][0].contentPatch.mrn).toBe('TST-0042-7790');
  });
});

describe('the form never lists itself', () => {
  // @spec UI-SCORE-DUP-011
  it('drops a match with the form\'s own ID, also from a response to a check sent before the create returned', async () => {
    const { preview, calls } = controlledPreview();
    const onChange = vi.fn();
    check = createDuplicateCheck({ preview, onChange });
    const SELF = Object.freeze({ ...MATCH, id: 'EV-1151' });

    // A check sent while the form is not yet created; the create returns before the answer.
    check.update(newForm());
    await advance(DELAY);
    expect(calls[0].request.programCode).toBe('HAVEN');
    check.update(newForm({ evaluationId: 'EV-1151' }));
    calls[0].resolve(previewData([MATCH, SELF]));
    await flush();
    expect(check.getState().matches, 'the new record is not its own duplicate').toEqual([MATCH]);
    expect(onChange.mock.calls.at(-1)[0].matches).toEqual([MATCH]);

    // A warning already showing the record when its ID arrives loses that line too.
    check.dispose();
    const second = controlledPreview();
    check = createDuplicateCheck({ preview: second.preview, onChange });
    check.update(newForm());
    await advance(DELAY);
    second.calls[0].resolve(previewData([SELF, OTHER_MATCH]));
    await flush();
    expect(check.getState().matches).toEqual([SELF, OTHER_MATCH]);
    check.update(newForm({ evaluationId: 'EV-1151' }));
    expect(check.getState().matches).toEqual([OTHER_MATCH]);
  });
});
