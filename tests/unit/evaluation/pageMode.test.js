// Unit tests for the evaluation page mode, src/evaluation/pageMode.js
// pageModeFor(record) (sub-slice 3d, area D6): the fixed precedence score,
// review, verify, coach, read over the record's `allowedActions`, `read` for a
// status key the client does not know, inputs limited to the status key and
// `allowedActions`, and one shared function for the evaluation page and the
// pipeline side panel.
//
// Staged under tests/_pending/unit/evaluation/; the 3d pre-flight moves it to
// tests/unit/evaluation/, so the imports below are relative to that final
// place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md (Page
// Modes: the precedence table, "A status key the client does not know yields
// read before any action is tested", the side panel calling the same
// function) and the design-system design (UI-DS-LABEL-016: a status key with
// no label falls back to `read`). The known status keys are EVAL's
// EVALUATION_STATUS_KEYS (src/domain/schemas/evaluation.js), the same keys
// STATUS_LABELS labels.
//
// Contract choices where the designs leave the detail open:
//   - pageModeFor takes the record as its only argument (UI-PAGE-MODE-002
//     names `pageModeFor(record)`); a second argument, if the implementation
//     accepts one, does not change the result.
//   - The side panel (src/work/PipelineSidePanel.jsx) and the page
//     (src/evaluation/EvaluationPage.jsx) import pageModeFor from
//     src/evaluation/pageMode.js (decision G15, evaluation page Module Map).
//
// Vitest project 'ui'. Test data only.

import { describe, expect, it } from 'vitest';

import { pageModeFor } from '../../../src/evaluation/pageMode.js';
import { EVALUATION_STATUS_KEYS } from '../../../src/domain/schemas/evaluation.js';
import { STATUS_LABELS } from '../../../src/ui/labels.js';
import { groundlineSourceFiles, readRepoFile, stripComments } from '../helpers/formatting.js';

const SCORE_ACTIONS = ['update', 'submit'];
const REVIEW_ACTIONS = ['closeNotEscalated', 'returnForRework', 'assignToOperations'];
const VERIFY_ACTIONS = ['acceptCoaching', 'returnCoaching'];
const COACH_ACTIONS = ['saveCoachingDraft', 'submitCoaching'];
/** Actions that select no mode: dialogs from the More actions menu. */
const OTHER_ACTIONS = ['adminReopen', 'correctEncounter', 'correctCareNavigator', 'deleteDraft', 'restoreDraft', 'reassignSlaOwner'];

function record(status, allowedActions) {
  return { status, allowedActions };
}

describe('pageModeFor: inputs', () => {
  // @spec UI-PAGE-MODE-002
  it('reads only the record status key and allowedActions', () => {
    const read = new Set();
    const target = { status: 'submitted', allowedActions: ['returnForRework'] };
    const guarded = new Proxy(target, {
      get(obj, key) {
        if (typeof key === 'string') read.add(key);
        if (typeof key === 'string' && !(key in obj) && key !== 'then' && key !== 'toJSON') {
          throw new Error(`pageModeFor read the record field "${key}"`);
        }
        return obj[key];
      },
    });
    expect(pageModeFor(guarded)).toBe('review');
    expect([...read].filter((k) => k !== 'status' && k !== 'allowedActions')).toEqual([]);
  });

  // @spec UI-PAGE-MODE-002
  it("reads the action names of EVAL's full projection, whose allowedActions entries are { action, requires, minLength }", () => {
    const entry = (action) => ({ action, requires: {}, minLength: null });
    expect(pageModeFor(record('draft', [entry('update'), entry('submit'), entry('deleteDraft')]))).toBe('score');
    expect(pageModeFor(record('submitted', [entry('returnForRework')]))).toBe('review');
    expect(pageModeFor(record('closed', [entry('adminReopen')]))).toBe('read');
  });

  // @spec UI-PAGE-MODE-002
  it('returns the same mode for records that differ only outside status and allowedActions', () => {
    const lean = record('assigned_ops', ['saveCoachingDraft', 'submitCoaching']);
    const rich = {
      ...lean,
      id: 'EV-1034',
      version: 9,
      deleted: { atIso: '2026-10-06T17:00:00.000Z', byUserId: 'USR-1', reason: 'Not a real deletion.' },
      reworkInProgress: true,
      activeAttempt: null,
      closure: null,
      assignedOpsUserId: null,
    };
    expect(pageModeFor(rich)).toBe(pageModeFor(lean));
    expect(pageModeFor(rich)).toBe('coach');
  });

  // @spec UI-PAGE-MODE-002, UI-PAGE-MODE-008
  it('treats a missing or empty allowedActions as no actions', () => {
    expect(pageModeFor({ status: 'closed' })).toBe('read');
    expect(pageModeFor(record('closed', []))).toBe('read');
  });
});

describe('pageModeFor: each mode', () => {
  // @spec UI-PAGE-MODE-004
  it.each(SCORE_ACTIONS)('returns score when allowedActions contains %s', (action) => {
    expect(pageModeFor(record('draft', [action]))).toBe('score');
    expect(pageModeFor(record('returned', ['deleteDraft', action]))).toBe('score');
  });

  // @spec UI-PAGE-MODE-005
  it.each(REVIEW_ACTIONS)('returns review when allowedActions contains %s and no score action', (action) => {
    expect(pageModeFor(record('submitted', [action]))).toBe('review');
    expect(pageModeFor(record('submitted', ['reassignSlaOwner', action]))).toBe('review');
  });

  // @spec UI-PAGE-MODE-006
  it.each(VERIFY_ACTIONS)('returns verify when allowedActions contains %s and no score or review action', (action) => {
    expect(pageModeFor(record('coaching_delivered', [action]))).toBe('verify');
  });

  // @spec UI-PAGE-MODE-007
  it.each(COACH_ACTIONS)('returns coach when allowedActions contains %s and no score, review or verify action', (action) => {
    expect(pageModeFor(record('assigned_ops', [action]))).toBe('coach');
  });

  // @spec UI-PAGE-MODE-008
  it('returns read when allowedActions holds none of the mode actions', () => {
    expect(pageModeFor(record('closed', OTHER_ACTIONS))).toBe('read');
    for (const action of OTHER_ACTIONS) expect(pageModeFor(record('closed', [action])), action).toBe('read');
    expect(pageModeFor(record('submitted', ['bulkAssignToOperations', 'bulkAcceptCoaching']))).toBe('read');
  });
});

describe('pageModeFor: precedence', () => {
  // @spec UI-PAGE-MODE-003
  it('tests score, review, verify, coach, read in that order and returns the first match', () => {
    const all = [...COACH_ACTIONS, ...VERIFY_ACTIONS, ...REVIEW_ACTIONS, ...SCORE_ACTIONS];
    expect(pageModeFor(record('submitted', all))).toBe('score');
    expect(pageModeFor(record('submitted', [...COACH_ACTIONS, ...VERIFY_ACTIONS, ...REVIEW_ACTIONS]))).toBe('review');
    expect(pageModeFor(record('coaching_delivered', [...COACH_ACTIONS, ...VERIFY_ACTIONS]))).toBe('verify');
    expect(pageModeFor(record('assigned_ops', [...COACH_ACTIONS, ...OTHER_ACTIONS]))).toBe('coach');
    expect(pageModeFor(record('closed', OTHER_ACTIONS))).toBe('read');
  });

  // @spec UI-PAGE-MODE-003
  it('does not depend on the order of allowedActions', () => {
    const forward = [...SCORE_ACTIONS, ...REVIEW_ACTIONS, ...VERIFY_ACTIONS, ...COACH_ACTIONS];
    expect(pageModeFor(record('submitted', [...forward].reverse()))).toBe('score');
    expect(pageModeFor(record('submitted', ['submitCoaching', 'acceptCoaching', 'closeNotEscalated']))).toBe('review');
    expect(pageModeFor(record('submitted', ['returnCoaching', 'saveCoachingDraft']))).toBe('verify');
  });
});

describe('pageModeFor: unknown status keys', () => {
  // @spec UI-PAGE-MODE-009, UI-DS-LABEL-016
  it('returns read for a status key the client does not know, whatever allowedActions holds', () => {
    for (const status of ['archived', 'in_review', '', null, undefined, 'Closed']) {
      expect(Object.hasOwn(STATUS_LABELS, String(status)), `${status} has no label`).toBe(false);
      expect(pageModeFor(record(status, [...SCORE_ACTIONS, ...REVIEW_ACTIONS, ...VERIFY_ACTIONS, ...COACH_ACTIONS])), String(status)).toBe('read');
      expect(pageModeFor(record(status, ['update'])), String(status)).toBe('read');
    }
  });

  // @spec UI-PAGE-MODE-009
  it('tests actions for every known status key', () => {
    for (const status of EVALUATION_STATUS_KEYS) {
      expect(Object.hasOwn(STATUS_LABELS, status), `${status} is labelled`).toBe(true);
      expect(pageModeFor(record(status, ['update'])), status).toBe('score');
    }
  });

  // @spec UI-PAGE-MODE-009
  it('does not read allowedActions for an unknown status key', () => {
    const target = { status: 'archived' };
    Object.defineProperty(target, 'allowedActions', {
      get() {
        throw new Error('allowedActions was read for an unknown status');
      },
    });
    expect(pageModeFor(target)).toBe('read');
  });
});

describe('one shared pageModeFor', () => {
  const IMPORT = /import\s*\{[^}]*\bpageModeFor\b[^}]*\}\s*from\s*['"][^'"]*evaluation\/pageMode(\.js)?['"]/;

  // @spec UI-PAGE-MODE-015
  it('is imported by the evaluation page and the pipeline side panel from src/evaluation/pageMode.js', () => {
    for (const rel of ['src/evaluation/EvaluationPage.jsx', 'src/work/PipelineSidePanel.jsx']) {
      const source = stripComments(readRepoFile(rel));
      expect(source, rel).toMatch(IMPORT);
    }
  });

  // @spec UI-PAGE-MODE-015
  it('is defined once, in src/evaluation/pageMode.js', () => {
    const definitions = groundlineSourceFiles({ extensions: ['.js', '.jsx'] })
      .filter((rel) => rel.startsWith('src/'))
      .filter((rel) => /(function\s+pageModeFor\b|\bpageModeFor\s*=\s*(\(|function|async))/.test(stripComments(readRepoFile(rel))));
    expect(definitions).toEqual(['src/evaluation/pageMode.js']);
  });
});
