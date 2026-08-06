// Code-only results (sub-slice 5a, area A5, decisions G97 and G98): the
// evaluation page, its More actions dialogs and the action panels that reuse
// src/evaluation/actionResults.js from slice 5 branch on a failed response's
// `error.code` only. Every code the Results table does not list gets one
// warning result whatever the HTTP status, and the danger copy ("Nothing was
// saved.") stays keyed on INTEGRITY_VIOLATION and INTERNAL_ERROR, never on a
// 5xx status.
//
// Staged under tests/_pending/unit/evaluation/; the 5a pre-flight moves it
// unchanged to tests/unit/evaluation/, so the imports below are relative to
// that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/evaluation-page/evaluation-page-design.md (Results,
// Errors, and Conflicts: the rows "500 INTEGRITY_VIOLATION, INTERNAL_ERROR:
// Danger message with the request ID; nothing was saved; inputs kept" and
// "Any other code, whatever its status: Warning message with error.message as
// written and the request ID ... The HTTP status picks no handling, so a 5xx
// with an unlisted code is not shown as a server error"; Decisions row
// "Unlisted error code"), UI-PAGE-ERR-001, and
// docs/research/slice4/4c-coherence.md (its finding that kindOf() read
// error.status for an unlisted code; UI-PAGE-ERR-001 is [x]).
//
// tests/unit/evaluation/actionResults.test.js keeps the per-code handling;
// this file pins the status-blind half under every status, the rendered copy
// of the dialog feedback, and a source rule over src/evaluation/ so the slice
// 5 panels cannot reintroduce a status branch.
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is fictional.
import { createElement } from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { ApiError } from '../../../src/data/api.js';
import { handleActionResult } from '../../../src/evaluation/actionResults.js';
import { ActionFeedback } from '../../../src/evaluation/dialogs/actionDialog.jsx';
import { EVAL_ID } from '../../helpers/ui/evaluation-projections.js';
import { groundlineSourceFiles, readRepoFile, stripComments } from '../helpers/formatting.js';

const STATUSES = Object.freeze([0, 200, 400, 403, 404, 409, 422, 500, 502, 503]);
const UNLISTED = Object.freeze(['ARCHIVE_LOCKED', 'RATE_LIMITED', 'BULK_ITEM_NOT_ELIGIBLE']);
const SERVER_ERROR_CODES = Object.freeze(['INTERNAL_ERROR', 'INTEGRITY_VIOLATION']);
const NOTHING_SAVED = 'Nothing was saved.';

function apiError(status, code, message) {
  const requestId = `req-${code.toLowerCase().replace(/_/g, '-')}-${status}`;
  return new ApiError({ code, status, message, fields: {}, details: { requestId } });
}

function context() {
  return {
    evaluationId: EVAL_ID,
    action: 'deleteDraft',
    bound: { id: EVAL_ID, version: 3, status: 'draft', allowedActions: [], timeline: [] },
    fieldPaths: ['reason'],
    dirty: true,
    refetch: vi.fn(() => Promise.resolve(null)),
    users: [],
    timeZone: 'America/New_York',
  };
}

const resultFor = (status, code, message = `Server text for ${code}.`) => handleActionResult({ error: apiError(status, code, message) }, context());

describe('the result kind is chosen by error.code alone', () => {
  // @spec UI-PAGE-ERR-001
  it.each(UNLISTED)('gives the unlisted code %s one kind under every status, a 5xx and no status included', async (code) => {
    const kinds = new Set();
    for (const status of STATUSES) {
      const result = await resultFor(status, code);
      kinds.add(result.kind);
      expect(result.message, `status ${status}`).toBe(`Server text for ${code}.`);
      expect(result.keepInputs, `status ${status}`).toBe(true);
      expect(result.autoRetry, `status ${status}`).toBe(false);
    }
    expect([...kinds]).toEqual(['other']);
  });

  // @spec UI-PAGE-ERR-001
  it('gives every unlisted code the same kind as every other unlisted code', async () => {
    const kinds = new Set();
    for (const code of UNLISTED) kinds.add((await resultFor(500, code)).kind);
    expect(kinds.size).toBe(1);
  });

  // @spec UI-PAGE-ERR-001
  it.each(SERVER_ERROR_CODES)('gives %s the server-error kind under every status, never by its 500', async (code) => {
    for (const status of STATUSES) expect((await resultFor(status, code)).kind, `status ${status}`).toBe('server_error');
  });

  // @spec UI-PAGE-ERR-001
  it.each([
    ['VALIDATION_FAILED', 'validation'],
    ['STALE_VERSION', 'stale'],
    ['FORBIDDEN', 'guard'],
    ['STORE_UNAVAILABLE', 'store_unavailable'],
  ])('keeps the kind of the listed code %s when a 5xx carries it', async (code, kind) => {
    for (const status of [500, 502, 503]) expect((await resultFor(status, code)).kind, `status ${status}`).toBe(kind);
  });

  // @spec UI-PAGE-ERR-001
  it('never treats a 503 with an unlisted code as retryable', async () => {
    const result = await resultFor(503, 'ARCHIVE_LOCKED');
    expect(result.kind).not.toBe('retryable');
    expect(result.kind).not.toBe('store_unavailable');
    expect(result.autoRetry).toBe(false);
  });
});

describe('the dialog feedback copy follows the code', () => {
  async function renderFeedback(status, code, message) {
    const failure = await resultFor(status, code, message);
    render(createElement(ActionFeedback, { failure }));
    return failure;
  }

  // @spec UI-PAGE-ERR-001
  it.each([500, 502, 503])('shows an unlisted code under %i as the warning with the message as written, not the danger copy', async (status) => {
    await renderFeedback(status, 'ARCHIVE_LOCKED', 'This draft is archived and cannot change.');
    expect(screen.getByText('This draft is archived and cannot change.')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText(NOTHING_SAVED)).toBeNull();
    expect(screen.getByText(`req-archive-locked-${status}`)).toBeInTheDocument();
  });

  // @spec UI-PAGE-ERR-001
  it.each([
    ['INTERNAL_ERROR', 418],
    ['INTERNAL_ERROR', 500],
    ['INTEGRITY_VIOLATION', 409],
    ['INTEGRITY_VIOLATION', 500],
  ])('shows %s (status %i) as the danger message: nothing was saved', async (code, status) => {
    await renderFeedback(status, code, 'Something went wrong on the server.');
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Something went wrong on the server.');
    expect(alert).toHaveTextContent(NOTHING_SAVED);
  });
});

describe('no evaluation surface branches on the HTTP status of a failure', () => {
  // A read of `.status` or `.httpStatus` on an error, a failure or an outcome's error.
  const STATUS_READ = /\b(?:error|err|e|failure|lastFailure|apiError|outcome\.error|result\.error)\??\.(?:status|httpStatus)\b/g;
  // A comparison of a status number with 5xx (a branch on "server error by status").
  const FIVE_XX = /\bstatus\s*(?:>=|>|===|==)\s*5\d\d\b/g;

  // @spec UI-PAGE-ERR-001
  it('reads no error status in src/evaluation/ (the page, its dialogs and its action panels)', () => {
    const files = groundlineSourceFiles({ extensions: ['.js', '.jsx'] }).filter((rel) => rel.startsWith('src/evaluation/'));
    expect(files).toContain('src/evaluation/actionResults.js');
    const hits = [];
    for (const rel of files) {
      const code = stripComments(readRepoFile(rel));
      for (const pattern of [STATUS_READ, FIVE_XX]) for (const match of code.matchAll(pattern)) hits.push(`${rel}: ${match[0]}`);
    }
    expect(hits).toEqual([]);
  });
});
