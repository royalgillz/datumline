// MDATA's pure snippet functions (master-data design, Data Model, Snippet):
//
//   - `renderSnippet(body, context)` replaces `{rubric}` with
//     `context.rubricName`, `{timestamp}` with `context.evidenceTimestamp` and
//     `{flag}` with `context.flagName`, leaves a placeholder as written when
//     its value is absent (null or undefined), and returns
//     `{ text, unfilled }`, where `unfilled` lists each placeholder left as
//     written, once, in order of first appearance.
//   - `isSnippetEdited(text, body, context)` is true unless the field text,
//     normalized as multiline master-record text (`\r\n` to `\n`, trimmed),
//     equals the normalized `renderSnippet(body, context).text`.
//   - `findMrnLikeText(text)` returns every run of six or more digits, in text
//     order and as written, where digits separated only by a single space or
//     a single hyphen count as one run (`123-456`, the digits of `SYN-123456`).
//   - `unknownPlaceholders(body)` returns the brace-delimited tokens of a body
//     other than the three placeholders, as written, once each: the snippet
//     save refuses a body that holds any.
//
//   - `rankSnippets(snippets, context)` keeps the snippets the slash-insert
//     picker may offer for a field and orders them (Snippet, Ranking).
// Pure module: no clock, randomness, environment or storage.
// @spec MDATA-SNIP-014, MDATA-SNIP-015, MDATA-SNIP-016, DATA-DOMAIN-019
import { normalizeMultilineText } from './schemas/validate.js';

/** Each placeholder a snippet body may hold, with the context key that fills it. */
export const SNIPPET_PLACEHOLDERS = Object.freeze({
  '{rubric}': 'rubricName',
  '{timestamp}': 'evidenceTimestamp',
  '{flag}': 'flagName',
});

/** The shortest digit run treated as a possible patient identifier. */
export const MRN_LIKE_MIN_DIGITS = 6;

const PLACEHOLDER_RE = /\{(?:rubric|timestamp|flag)\}/g;
const BRACE_TOKEN_RE = /\{[^{}]+\}/g;
const DIGIT_RUN_RE = /\d(?:[ -]?\d)*/g;

/**
 * The body with its placeholders filled from the context.
 * @param {string} body
 * @param {{ rubricName?: unknown, evidenceTimestamp?: unknown, flagName?: unknown }} [context]
 * @returns {{ text: string, unfilled: string[] }}
 * @spec MDATA-SNIP-015
 */
export function renderSnippet(body, context = {}) {
  const unfilled = [];
  const text = String(body ?? '').replace(PLACEHOLDER_RE, (placeholder) => {
    const value = context?.[SNIPPET_PLACEHOLDERS[placeholder]];
    if (value === undefined || value === null) {
      if (!unfilled.includes(placeholder)) unfilled.push(placeholder);
      return placeholder;
    }
    return String(value);
  });
  return { text, unfilled };
}

/**
 * Whether the field text differs from the rendered snippet.
 * @param {string} text the field text as saved
 * @param {string} body the snippet body that was inserted
 * @param {object} [context] the context the snippet was rendered with
 * @returns {boolean}
 * @spec MDATA-SNIP-016
 */
export function isSnippetEdited(text, body, context = {}) {
  const field = normalizeMultilineText(typeof text === 'string' ? text : '');
  const rendered = normalizeMultilineText(renderSnippet(body, context).text);
  return field !== rendered;
}

/**
 * Every run of six or more digits in the text, as written.
 * @param {string} text
 * @returns {string[]}
 * @spec MDATA-SNIP-014
 */
export function findMrnLikeText(text) {
  if (typeof text !== 'string') return [];
  const matches = [];
  for (const [run] of text.matchAll(DIGIT_RUN_RE)) {
    if (run.replace(/\D/g, '').length >= MRN_LIKE_MIN_DIGITS) matches.push(run);
  }
  return matches;
}

/**
 * The brace-delimited tokens of a body that are not `{rubric}`, `{timestamp}`
 * or `{flag}`, as written, once each in order of first appearance.
 * @param {string} body
 * @returns {string[]}
 * @spec MDATA-SNIP-012
 */
export function unknownPlaceholders(body) {
  if (typeof body !== 'string') return [];
  const unknown = [];
  for (const [token] of body.matchAll(BRACE_TOKEN_RE)) {
    if (!Object.hasOwn(SNIPPET_PLACEHOLDERS, token) && !unknown.includes(token)) unknown.push(token);
  }
  return unknown;
}

const RATING_BANDS = Object.freeze({ 1: 'low', 2: 'low', 3: 'mid', 4: 'high', 5: 'high' });
const TAGS = ['rubricCode', 'ratingBand', 'flagCode'];

/**
 * The snippets the picker offers for a field: Active, not soft-deleted, of
 * the context's program and field kind, every set tag equal to the context's
 * value (an absent context value counts as different), the title holding a
 * non-empty `query` case-insensitively; ordered by matching tags (most first),
 * then title case-insensitively. Returns a new array of the input objects.
 * @param {object[]} snippets
 * @param {{ programCode: string, fieldKind: string, rubricCode?: string|null, rating?: number|null, flagCode?: string|null, query?: string }} context
 * @returns {object[]}
 * @spec MDATA-SNIP-017, MDATA-SNIP-018
 */
export function rankSnippets(snippets, context = {}) {
  const values = { rubricCode: context.rubricCode, ratingBand: RATING_BANDS[context.rating], flagCode: context.flagCode };
  const query = String(context.query ?? '').toLowerCase();
  const ranked = [];
  for (const snippet of snippets ?? []) {
    if (snippet.status !== 'active' || snippet.deleted) continue;
    if (snippet.programCode !== context.programCode || snippet.fieldKind !== context.fieldKind) continue;
    const set = TAGS.filter((tag) => snippet[tag] !== undefined && snippet[tag] !== null);
    if (set.some((tag) => values[tag] == null || snippet[tag] !== values[tag])) continue;
    if (query && !String(snippet.title ?? '').toLowerCase().includes(query)) continue;
    ranked.push({ snippet, tags: set.length, title: String(snippet.title ?? '').toLowerCase() });
  }
  ranked.sort((a, b) => b.tags - a.tags || (a.title < b.title ? -1 : a.title > b.title ? 1 : 0));
  return ranked.map((entry) => entry.snippet);
}
