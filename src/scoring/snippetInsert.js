// The adapter from MDATA's snippet functions (src/domain/snippets.js) to the
// design system's Textarea `slashInsert` prop, and the snippet record of a
// comment (scoring-form design, Snippets in Comment Fields; design-system
// design, Slash insert). Pure: no React, no request; the snippets come from
// DATA's bootstrap cache.

import { isSnippetEdited, rankSnippets, renderSnippet } from '../domain/snippets.js';

const PLACEHOLDER = /\{(?:rubric|timestamp|flag)\}/;

/**
 * The picker options for a comment field, ranked by MDATA's rankSnippets.
 * @param {object[]} snippets the bootstrap snippets
 * @param {{ programCode: string, fieldKind: 'rubric_comment'|'flag_comment', rubricCode?: string, rating?: number|string|null, flagCode?: string }} select
 * @param {string} query the text typed after `/`
 * @returns {{ id: string, title: string, preview: string }[]}
 * @spec UI-SCORE-SNIP-003, UI-SCORE-SNIP-004
 */
export function snippetOptions(snippets, select, query) {
  return rankSnippets(snippets, { ...select, query }).map((s) => ({ id: s.id, title: s.title, preview: s.body }));
}

/** The render context with absent values and an empty evidence timestamp left out. */
function cleanContext(context) {
  const out = {};
  for (const key of ['rubricName', 'evidenceTimestamp', 'flagName']) {
    const v = context?.[key];
    if (v !== undefined && v !== null && !(typeof v === 'string' && v.trim() === '')) out[key] = v;
  }
  return out;
}

/**
 * The text a snippet inserts, its unfilled placeholders in order, and the
 * comment's snippet record `{ snippetId, context }`.
 * @param {{ id: string, body: string }} snippet
 * @param {{ rubricName?: string, evidenceTimestamp?: string|null, flagName?: string }} context
 * @spec UI-SCORE-SNIP-005, UI-SCORE-SNIP-008
 */
export function renderInsertion(snippet, context) {
  const used = cleanContext(context);
  const { text, unfilled } = renderSnippet(snippet.body, used);
  return { text, unfilled, record: { snippetId: snippet.id, context: used } };
}

/**
 * The Textarea `slashInsert` prop for one comment field. `onSelect` only
 * computes the text (the field may still refuse it for length); the record
 * reaches `onInsert` through `onInserted`, once the text went in (UI-DS,
 * Slash insert callbacks).
 * @param {{ snippets: object[], select: object, context: object, onInsert: (record: { snippetId: string, context: object }) => void }} options
 * @spec UI-SCORE-SNIP-001, UI-SCORE-SNIP-003, UI-SCORE-SNIP-004, UI-SCORE-SNIP-005, UI-SCORE-SNIP-008, DATA-BUILD-022
 */
export function slashInsertFor({ snippets, select, context, onInsert }) {
  const find = (id) => (snippets ?? []).find((s) => s.id === id);
  return {
    getOptions: (query) => snippetOptions(snippets, select, query),
    onSelect(id) {
      const snippet = find(id);
      if (!snippet) return { text: '', unfilled: [] };
      const { text, unfilled } = renderInsertion(snippet, context);
      return { text, unfilled };
    },
    onInserted(id) {
      const snippet = find(id);
      if (snippet) onInsert?.(renderInsertion(snippet, context).record);
    },
  };
}

/**
 * The non-blocking hint for the first placeholder still in the text, or null.
 * @param {string} text
 * @returns {string|null}
 * @spec UI-SCORE-SNIP-007
 */
export function placeholderHint(text) {
  const match = typeof text === 'string' ? PLACEHOLDER.exec(text) : null;
  return match ? `Fill in ${match[0]} before you submit.` : null;
}

/**
 * Whether the comment text still equals the inserted snippet.
 * @param {string} text the comment text
 * @param {{ snippetId: string, context?: object }|null} record the comment's commentSnippet
 * @param {(id: string) => ({ body: string }|null)} snippetsById
 * @returns {boolean}
 * @spec UI-SCORE-SNIP-011
 */
export function isUneditedInsertion(text, record, snippetsById) {
  const snippet = record ? snippetsById(record.snippetId) : null;
  if (!snippet) return false;
  return !isSnippetEdited(text, snippet.body, record.context ?? {});
}

/**
 * The lookup `validateEvaluationForSubmit` and `isUneditedInsertion` take:
 * the snippet (with its `body`) by ID, or null.
 * @param {object[]} snippets
 * @returns {(id: string) => object|null}
 * @spec UI-SCORE-SNIP-012
 */
export function snippetsByIdFrom(snippets) {
  const byId = new Map((snippets ?? []).map((s) => [s.id, s]));
  return (id) => byId.get(id) ?? null;
}
