// MDATA's pure snippet functions in the shared domain module
// (src/domain/snippets.js, sub-slice 2c addendum): `renderSnippet(body,
// context)`, `isSnippetEdited(text, body, context)` and
// `findMrnLikeText(text)`.
//
// Expected behavior comes from docs/intent/master-data/master-data-design.md,
// Data Model, Snippet:
//   - Placeholders: a body may hold only `{rubric}`, `{timestamp}` and
//     `{flag}`; renderSnippet replaces `{rubric}` with context.rubricName,
//     `{timestamp}` with context.evidenceTimestamp and `{flag}` with
//     context.flagName, leaves a placeholder as written when its value is
//     absent, and returns `{ text, unfilled: [placeholder] }`;
//   - No patient identifiers: findMrnLikeText returns every run of six or
//     more digits, digits separated only by single spaces or single hyphens
//     counting as one run (`123-456` and `SYN-123456` both match), which also
//     catches dates and phone numbers written as digits;
//   - Edited or not: isSnippetEdited is true unless the field text, normalized
//     as multiline master-record text (`\r\n` to `\n`, trimmed: MDATA-REC-010),
//     equals the normalized renderSnippet(body, context).text;
// and from docs/intent/data-platform/data-platform-design.md, Module Map
// (slice 2), Shared domain module files (`snippets.js`: renderSnippet,
// isSnippetEdited, findMrnLikeText, MDATA, 2c addendum) and the purity rules.
//
// Read from the design where it names no more: a placeholder in `unfilled`
// is the braced token as written (`{flag}`), since the design's placeholders
// are those tokens; a match of findMrnLikeText is the run as written in the
// text, separators included, since the save message quotes it ("Remove the
// digit sequence {match}.").
//
// Not asserted, because no design or spec fixes it: the order of `unfilled`
// and whether a placeholder repeated in the body appears once or twice there;
// whether an empty-string context value counts as present; how renderSnippet
// treats a brace token that is not a placeholder (the save refuses such
// bodies, MDATA-SNIP-012); the order of matches beyond text order.
//
// Test data only: every phrase and number below is synthetic.
//
// Vitest project 'server' (node environment).
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import * as snippets from '../../src/domain/snippets.js';
import { findMrnLikeText, isSnippetEdited, renderSnippet } from '../../src/domain/snippets.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

const FULL_CONTEXT = Object.freeze({ rubricName: 'Greeting and verification', evidenceTimestamp: '02:15', flagName: 'Missed callback' });

describe('snippets.js module (DATA-DOMAIN-019)', () => {
  // @spec DATA-DOMAIN-019, MDATA-SNIP-014, MDATA-SNIP-015, MDATA-SNIP-016
  it('exports renderSnippet, isSnippetEdited and findMrnLikeText from src/domain/snippets.js', () => {
    for (const name of ['renderSnippet', 'isSnippetEdited', 'findMrnLikeText']) {
      expect(typeof snippets[name], name).toBe('function');
    }
  });

  // @spec DATA-DOMAIN-019
  it('keeps the snippet functions pure: no clock, randomness, environment, file system or React', () => {
    const source = readFileSync(path.join(repoRoot, 'src', 'domain', 'snippets.js'), 'utf8');
    expect(source).not.toMatch(/Date\.now\s*\(/);
    expect(source).not.toMatch(/new Date\(\s*\)/);
    expect(source).not.toMatch(/Math\.random\s*\(/);
    expect(source).not.toMatch(/process\.env/);
    expect(source).not.toMatch(/from\s+['"](node:|fs|react)/);
  });
});

describe('renderSnippet(body, context) (MDATA-SNIP-015)', () => {
  // @spec MDATA-SNIP-015
  it('replaces {rubric}, {timestamp} and {flag} with the context values and reports nothing unfilled', () => {
    const result = renderSnippet('Under {rubric}, at {timestamp} the call showed {flag}.', FULL_CONTEXT);
    expect(result).toEqual({
      text: 'Under Greeting and verification, at 02:15 the call showed Missed callback.',
      unfilled: [],
    });
  });

  // @spec MDATA-SNIP-015
  it('replaces every occurrence of a placeholder', () => {
    const { text, unfilled } = renderSnippet('{rubric}: see {rubric} guidance.', { rubricName: 'Call closure' });
    expect(text).toBe('Call closure: see Call closure guidance.');
    expect(unfilled).toEqual([]);
  });

  // @spec MDATA-SNIP-015
  it('leaves a placeholder whose context value is absent as written and lists it in unfilled', () => {
    const result = renderSnippet('At {timestamp} the navigator skipped {flag}.', { evidenceTimestamp: '04:40' });
    expect(result.text).toBe('At 04:40 the navigator skipped {flag}.');
    expect(result.unfilled).toEqual(['{flag}']);
  });

  // @spec MDATA-SNIP-015
  it('lists every absent placeholder and none of the filled ones', () => {
    const result = renderSnippet('{rubric} at {timestamp} with {flag}', {});
    expect(result.text).toBe('{rubric} at {timestamp} with {flag}');
    expect([...result.unfilled].sort()).toEqual(['{flag}', '{rubric}', '{timestamp}']);

    const partial = renderSnippet('{rubric} at {timestamp} with {flag}', { flagName: 'Wrong referral', rubricName: undefined, evidenceTimestamp: null });
    expect(partial.text).toBe('{rubric} at {timestamp} with Wrong referral');
    expect([...new Set(partial.unfilled)].sort()).toEqual(['{rubric}', '{timestamp}']);
  });

  // @spec MDATA-SNIP-015
  it('returns a body with no placeholders unchanged, with nothing unfilled', () => {
    expect(renderSnippet('Thank the caller and confirm the next step.', FULL_CONTEXT)).toEqual({
      text: 'Thank the caller and confirm the next step.',
      unfilled: [],
    });
  });

  // @spec MDATA-SNIP-015
  it('does not modify the context it is given', () => {
    const context = Object.freeze({ ...FULL_CONTEXT });
    renderSnippet('{rubric} {timestamp} {flag}', context);
    expect(context).toEqual(FULL_CONTEXT);
  });
});

describe('isSnippetEdited(text, body, context) (MDATA-SNIP-016)', () => {
  const BODY = 'Under {rubric} the navigator did not confirm the callback.';
  const CONTEXT = Object.freeze({ rubricName: 'Call closure' });
  const RENDERED = 'Under Call closure the navigator did not confirm the callback.';

  // @spec MDATA-SNIP-016
  it('is false when the field text equals the rendered snippet', () => {
    expect(isSnippetEdited(RENDERED, BODY, CONTEXT)).toBe(false);
  });

  // @spec MDATA-SNIP-016
  it('is false when the text differs only by surrounding whitespace or CRLF line ends (multiline normalization)', () => {
    expect(isSnippetEdited(`  ${RENDERED}\r\n`, BODY, CONTEXT)).toBe(false);
    expect(isSnippetEdited('First line.\r\nSecond line.', 'First line.\nSecond line.', {})).toBe(false);
    expect(isSnippetEdited('First line.\nSecond line.', '  First line.\r\nSecond line.  ', {})).toBe(false);
  });

  // @spec MDATA-SNIP-016
  it('is true when the user changed or added words', () => {
    expect(isSnippetEdited(`${RENDERED} The caller asked twice.`, BODY, CONTEXT)).toBe(true);
    expect(isSnippetEdited('Under Call closure the navigator confirmed the callback.', BODY, CONTEXT)).toBe(true);
    expect(isSnippetEdited('', BODY, CONTEXT)).toBe(true);
  });

  // @spec MDATA-SNIP-016
  it('is true for a change inside the text, which normalization does not remove', () => {
    expect(isSnippetEdited('Under Call closure the navigator did not  confirm the callback.', BODY, CONTEXT)).toBe(true);
    expect(isSnippetEdited('under call closure the navigator did not confirm the callback.', BODY, CONTEXT)).toBe(true);
  });

  // @spec MDATA-SNIP-016, MDATA-SNIP-015
  it('compares against the rendered text, so an unfilled placeholder left as inserted is unedited and a filled one is edited', () => {
    expect(isSnippetEdited('The call showed {flag}.', 'The call showed {flag}.', {})).toBe(false);
    expect(isSnippetEdited('The call showed Missed callback.', 'The call showed {flag}.', {})).toBe(true);
    expect(isSnippetEdited('The call showed Missed callback.', 'The call showed {flag}.', { flagName: 'Missed callback' })).toBe(false);
    // The raw body is not the reference once the context fills it.
    expect(isSnippetEdited(BODY, BODY, CONTEXT)).toBe(true);
  });
});

describe('findMrnLikeText(text) (MDATA-SNIP-014)', () => {
  // @spec MDATA-SNIP-014
  it('returns a run of six or more digits', () => {
    expect(findMrnLikeText('Account 123456 was read aloud.')).toEqual(['123456']);
    expect(findMrnLikeText('9876543210')).toEqual(['9876543210']);
  });

  // @spec MDATA-SNIP-014
  it('returns nothing for runs of five digits or fewer, and for text with no digits', () => {
    expect(findMrnLikeText('Call back within 12345 seconds.')).toEqual([]);
    expect(findMrnLikeText('Rated 4 of 5 on 3 rubrics.')).toEqual([]);
    expect(findMrnLikeText('Thank the caller.')).toEqual([]);
    expect(findMrnLikeText('')).toEqual([]);
  });

  // @spec MDATA-SNIP-014
  it('counts digits separated by single hyphens or single spaces as one run: 123-456 and SYN-123456 both match', () => {
    expect(findMrnLikeText('Ref 123-456 on file.')).toEqual(['123-456']);
    expect(findMrnLikeText('Ref 123 456 on file.')).toEqual(['123 456']);
    expect(findMrnLikeText('Record SYN-123456 opened.')).toEqual(['123456']);
    expect(findMrnLikeText('1-2-3-4-5-6')).toEqual(['1-2-3-4-5-6']);
  });

  // @spec MDATA-SNIP-014
  it('catches dates and phone numbers written as digits', () => {
    expect(findMrnLikeText('Seen on 2026-10-05.')).toEqual(['2026-10-05']);
    expect(findMrnLikeText('Call 555 123 4567 back.')).toEqual(['555 123 4567']);
  });

  // @spec MDATA-SNIP-014
  it('breaks a run at a double separator, another character or a letter', () => {
    expect(findMrnLikeText('123--456')).toEqual([]);
    expect(findMrnLikeText('123  456')).toEqual([]);
    expect(findMrnLikeText('123.456')).toEqual([]);
    expect(findMrnLikeText('123/456')).toEqual([]);
    expect(findMrnLikeText('123a456')).toEqual([]);
  });

  // @spec MDATA-SNIP-014
  it('returns every run in text order, without a trailing or leading separator', () => {
    expect(findMrnLikeText('First 111111, then 222-333, not 44 55.')).toEqual(['111111', '222-333']);
    expect(findMrnLikeText('Value -654321- ends here')).toEqual(['654321']);
  });
});
