// DATA's schema validation wrapper in the shared domain module:
// `validate(schema, value) -> { ok, value, fields }` over zod 4.6.7, and the
// multiline text rules it applies (Naming).
//
// Expected behavior comes from docs/intent/data-platform/data-platform-design.md:
// Shared Domain Module, "Schema validation" (`ok` true when the value conforms;
// `value` the parsed value with multiline text normalized; `fields` mapping
// every failing path, in the dotted form of the error envelope, to a display
// message; schemas strict, so an unknown key is a failing path rather than a
// dropped one), Shared conventions, Error envelope (dotted paths with array
// indexes as numbers, such as `items.2.baseVersion` and
// `content.results.L3.comment`) and Shared conventions, Naming (multiline text
// is stored after `\r\n` becomes `\n` and leading and trailing whitespace is
// trimmed; minimum-length rules count the trimmed text).
//
// Module contract (data-platform design, Module Map, shared domain module
// files, `schemas/`):
//   - `src/domain/schemas/validate.js` exports `validate(schema, value)`;
//   - the same file exports `multilineText({ min, max })`, a zod schema for a
//     multiline text field that normalizes the text before its length rules
//     run, so `min` counts the trimmed text and `max` the normalized text.
// Normalization happens inside the schema, before the length checks, so
// DATA-NAME-012 holds; a pass over the result could not do that.
//
// Tests build their schemas with zod directly. The rule that no caller uses
// zod directly governs application code; DATA-DOMAIN-017 scans `src/domain/`
// only.
//
// Not asserted, because no design or spec fixes it: `value` when `ok` is
// false, the wording of a display message, and the `fields` key for a failure
// at the root of the value (a value that is not an object at all).
//
// Vitest project 'server' (node environment).
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { validate, multilineText } from '../../../src/domain/schemas/validate.js';
import { expectNoEmDash } from '../../helpers/server/assertions.js';

/** Asserts that every `fields` value is a display message: a non-empty string without an em dash. */
function expectDisplayMessages(fields) {
  for (const [key, message] of Object.entries(fields)) {
    expect(typeof message, `fields[${JSON.stringify(key)}]`).toBe('string');
    expect(message.trim().length, `fields[${JSON.stringify(key)}]`).toBeGreaterThan(0);
  }
  expectNoEmDash(fields);
}

/** The sorted keys of a result's `fields`. */
function failingPaths(result) {
  return Object.keys(result.fields).sort();
}

const itemSchema = z.strictObject({ id: z.string(), baseVersion: z.number().int() });

const requestSchema = z.strictObject({
  name: z.string().min(1).max(100),
  baseVersion: z.number().int(),
  status: z.enum(['open', 'closed']),
});

describe('validate(schema, value): result shape', () => {
  // @spec DATA-DOMAIN-018
  it('returns { ok: true, value, fields: {} } for a conforming value', () => {
    const input = { name: 'Widget one', baseVersion: 3, status: 'open' };
    const result = validate(requestSchema, input);
    expect(Object.keys(result).sort()).toEqual(['fields', 'ok', 'value']);
    expect(result.ok).toBe(true);
    expect(result.value).toEqual({ name: 'Widget one', baseVersion: 3, status: 'open' });
    expect(result.fields).toEqual({});
  });

  // @spec DATA-DOMAIN-018
  it('returns the parsed value, not the input as given', () => {
    const schema = z.strictObject({ limit: z.number().int().default(50), cursor: z.string().optional() });
    const result = validate(schema, {});
    expect(result.ok).toBe(true);
    expect(result.value).toEqual({ limit: 50 });
    expect(result.fields).toEqual({});
  });

  // @spec DATA-DOMAIN-018
  it('returns ok false with a fields map, without throwing, for a failing value', () => {
    const result = validate(requestSchema, { name: 'Widget one', baseVersion: 'three', status: 'open' });
    expect(result.ok).toBe(false);
    expect(result).toHaveProperty('fields');
    expect(result.fields).toEqual({ baseVersion: expect.any(String) });
    expectDisplayMessages(result.fields);
  });

  // @spec DATA-DOMAIN-018
  it('returns ok false, without throwing, when the value is not an object', () => {
    for (const value of [null, undefined, 'text', 42, [], true]) {
      let result;
      expect(() => {
        result = validate(requestSchema, value);
      }, JSON.stringify(String(value))).not.toThrow();
      expect(result.ok, JSON.stringify(String(value))).toBe(false);
      expect(result.fields).toBeTypeOf('object');
      expect(result.fields).not.toBeNull();
      expect(Array.isArray(result.fields)).toBe(false);
      expectDisplayMessages(result.fields);
    }
  });
});

describe('validate(schema, value): failing paths', () => {
  // @spec DATA-DOMAIN-018
  it('lists every failing path, not only the first', () => {
    const result = validate(requestSchema, { name: '', baseVersion: 1.5, status: 'Open' });
    expect(result.ok).toBe(false);
    expect(failingPaths(result)).toEqual(['baseVersion', 'name', 'status']);
    expectDisplayMessages(result.fields);
  });

  // @spec DATA-DOMAIN-018
  it('lists a missing required key at its own path', () => {
    const result = validate(requestSchema, { name: 'Widget one' });
    expect(result.ok).toBe(false);
    expect(failingPaths(result)).toEqual(['baseVersion', 'status']);
    expectDisplayMessages(result.fields);
  });

  // @spec DATA-DOMAIN-018
  it('writes array indexes as numbers in the dotted path', () => {
    const schema = z.strictObject({ items: z.array(itemSchema).min(1) });
    const result = validate(schema, {
      items: [
        { id: 'WID-1', baseVersion: 1 },
        { id: 'WID-2', baseVersion: 2 },
        { id: 'WID-3', baseVersion: 'two' },
      ],
    });
    expect(result.ok).toBe(false);
    expect(failingPaths(result)).toEqual(['items.2.baseVersion']);
    expectDisplayMessages(result.fields);
  });

  // @spec DATA-DOMAIN-018
  it('writes record keys and nested object keys as dotted segments', () => {
    const schema = z.strictObject({
      content: z.strictObject({
        results: z.record(
          z.string(),
          z.strictObject({ rating: z.number().int().min(1).max(5), comment: z.string().min(1) }),
        ),
      }),
    });
    const result = validate(schema, {
      content: {
        results: {
          L1: { rating: 4, comment: 'Clear greeting.' },
          L3: { rating: 2, comment: '' },
          L7: { rating: 9, comment: 'Rating out of range.' },
        },
      },
    });
    expect(result.ok).toBe(false);
    expect(failingPaths(result)).toEqual(['content.results.L3.comment', 'content.results.L7.rating']);
    expectDisplayMessages(result.fields);
  });

  // @spec DATA-DOMAIN-018
  it('lists failing paths at several depths in one pass', () => {
    const schema = z.strictObject({
      baseVersion: z.number().int(),
      items: z.array(itemSchema),
      meta: z.strictObject({ reason: z.string().min(1) }),
    });
    const result = validate(schema, {
      baseVersion: null,
      items: [{ id: 7, baseVersion: 1 }, { id: 'WID-2', baseVersion: 2.5 }],
      meta: { reason: '' },
    });
    expect(result.ok).toBe(false);
    expect(failingPaths(result)).toEqual(['baseVersion', 'items.0.id', 'items.1.baseVersion', 'meta.reason']);
    expectDisplayMessages(result.fields);
  });

  // @spec DATA-DOMAIN-018
  it('keys fields only by dotted paths, with no brackets or other separators', () => {
    const schema = z.strictObject({ items: z.array(itemSchema), content: z.record(z.string(), z.number()) });
    const result = validate(schema, { items: [{ id: 'WID-1' }], content: { L3: 'x' } });
    expect(result.ok).toBe(false);
    expect(failingPaths(result)).toEqual(['content.L3', 'items.0.baseVersion']);
    for (const key of Object.keys(result.fields)) {
      expect(key).toMatch(/^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*$/);
    }
  });

  // @spec DATA-DOMAIN-018
  it('gives one display message per path when a path fails several rules', () => {
    const schema = z.strictObject({ code: z.string().min(5).regex(/^[A-Z]+$/) });
    const result = validate(schema, { code: 'ab' });
    expect(result.ok).toBe(false);
    expect(failingPaths(result)).toEqual(['code']);
    expect(typeof result.fields.code).toBe('string');
    expectDisplayMessages(result.fields);
  });
});

describe('validate(schema, value): unknown keys', () => {
  // @spec DATA-DOMAIN-018
  it('fails an unknown top-level key at its own path instead of dropping it', () => {
    const result = validate(requestSchema, { name: 'Widget one', baseVersion: 1, status: 'open', colour: 'red' });
    expect(result.ok).toBe(false);
    expect(failingPaths(result)).toEqual(['colour']);
    expectDisplayMessages(result.fields);
  });

  // @spec DATA-DOMAIN-018
  it('lists every unknown key, each at its own path', () => {
    const result = validate(requestSchema, {
      name: 'Widget one',
      baseVersion: 1,
      status: 'open',
      colour: 'red',
      size: 3,
    });
    expect(result.ok).toBe(false);
    expect(failingPaths(result)).toEqual(['colour', 'size']);
    expectDisplayMessages(result.fields);
  });

  // @spec DATA-DOMAIN-018
  it('fails unknown keys in nested objects and array elements at their dotted paths', () => {
    const schema = z.strictObject({
      items: z.array(itemSchema),
      content: z.strictObject({ summary: z.string() }),
    });
    const result = validate(schema, {
      items: [{ id: 'WID-1', baseVersion: 1 }, { id: 'WID-2', baseVersion: 2, extra: true }],
      content: { summary: 'Fine.', note: 'Not allowed here.' },
    });
    expect(result.ok).toBe(false);
    expect(failingPaths(result)).toEqual(['content.note', 'items.1.extra']);
    expectDisplayMessages(result.fields);
  });

  // @spec DATA-DOMAIN-018
  it('lists unknown keys together with invalid values', () => {
    const result = validate(requestSchema, { name: '', baseVersion: 1, status: 'open', id: 'WID-1', version: 4 });
    expect(result.ok).toBe(false);
    expect(failingPaths(result)).toEqual(['id', 'name', 'version']);
    expectDisplayMessages(result.fields);
  });
});

describe('validate(schema, value): multiline text', () => {
  const commentSchema = z.strictObject({ comment: multilineText({ max: 4000 }) });

  // @spec DATA-NAME-011, DATA-DOMAIN-018
  it('returns multiline text with \\r\\n turned into \\n and the ends trimmed', () => {
    const result = validate(commentSchema, { comment: '  \r\n First line.\r\nSecond line.\r\n\t ' });
    expect(result.ok).toBe(true);
    expect(result.value).toEqual({ comment: 'First line.\nSecond line.' });
    expect(result.fields).toEqual({});
  });

  // @spec DATA-NAME-011
  it('keeps inner whitespace and blank lines', () => {
    const result = validate(commentSchema, { comment: 'Opening.\r\n\r\n  Indented line.  \r\nClosing.' });
    expect(result.ok).toBe(true);
    expect(result.value.comment).toBe('Opening.\n\n  Indented line.  \nClosing.');
  });

  // @spec DATA-NAME-011
  it('returns already normalized text unchanged', () => {
    const text = 'Line one.\nLine two.';
    const result = validate(commentSchema, { comment: text });
    expect(result.ok).toBe(true);
    expect(result.value.comment).toBe(text);
  });

  // @spec DATA-NAME-011, DATA-DOMAIN-018
  it('normalizes multiline text inside arrays and records', () => {
    const schema = z.strictObject({
      notes: z.array(z.strictObject({ text: multilineText({ min: 1 }) })),
      content: z.strictObject({
        results: z.record(z.string(), z.strictObject({ comment: multilineText({}) })),
      }),
    });
    const result = validate(schema, {
      notes: [{ text: ' First note.\r\n' }, { text: '\r\nSecond\r\nnote. ' }],
      content: { results: { L3: { comment: '\tNeeds work.\r\nSee 04:35.\r\n' } } },
    });
    expect(result.ok).toBe(true);
    expect(result.value).toEqual({
      notes: [{ text: 'First note.' }, { text: 'Second\nnote.' }],
      content: { results: { L3: { comment: 'Needs work.\nSee 04:35.' } } },
    });
  });

  // @spec DATA-DOMAIN-018
  it('leaves a string that is not marked as multiline text as given', () => {
    const schema = z.strictObject({ secret: z.string(), comment: multilineText({}) });
    const result = validate(schema, { secret: '  pass word \r\n', comment: ' Noted. ' });
    expect(result.ok).toBe(true);
    expect(result.value).toEqual({ secret: '  pass word \r\n', comment: 'Noted.' });
  });

  // @spec DATA-NAME-011, DATA-DOMAIN-018
  it('fails a multiline field that is not a string at its path', () => {
    const result = validate(commentSchema, { comment: 42 });
    expect(result.ok).toBe(false);
    expect(failingPaths(result)).toEqual(['comment']);
    expectDisplayMessages(result.fields);
  });

  // A maximum length counts the normalized text: EVAL's 4,000-character limit
  // applies "after normalization" (EVAL-SAVE-004) and MDATA's length limits
  // "count the normalized text"; both rest on DATA's normalization.
  // @spec DATA-NAME-011
  it('counts a maximum length on the normalized text', () => {
    const schema = z.strictObject({ reason: multilineText({ max: 10 }) });
    const fits = validate(schema, { reason: '  abcde\r\nfghi  ' });
    expect(fits.ok).toBe(true);
    expect(fits.value.reason).toBe('abcde\nfghi');

    const over = validate(schema, { reason: 'abcde\r\nfghij' });
    expect(over.ok).toBe(false);
    expect(failingPaths(over)).toEqual(['reason']);
    expectDisplayMessages(over.fields);
  });
});

describe('validate(schema, value): minimum length of multiline text', () => {
  const reasonSchema = z.strictObject({ reason: multilineText({ min: 10, max: 4000 }) });

  // @spec DATA-NAME-012
  it('fails text whose trimmed length is under the minimum, however long the raw text', () => {
    const raw = '          short          \r\n';
    expect(raw.length).toBeGreaterThan(10);
    const result = validate(reasonSchema, { reason: raw });
    expect(result.ok).toBe(false);
    expect(failingPaths(result)).toEqual(['reason']);
    expectDisplayMessages(result.fields);
  });

  // @spec DATA-NAME-012
  it('fails text one character short of the minimum after trimming', () => {
    const result = validate(reasonSchema, { reason: `${' '.repeat(20)}nine char${' '.repeat(20)}` });
    expect(result.ok).toBe(false);
    expect(failingPaths(result)).toEqual(['reason']);
  });

  // @spec DATA-NAME-012
  it('passes text that meets the minimum once trimmed, and returns the trimmed text', () => {
    const result = validate(reasonSchema, { reason: '   ten chars!\r\n  ' });
    expect(result.ok).toBe(true);
    expect(result.value).toEqual({ reason: 'ten chars!' });
    expect(result.value.reason).toHaveLength(10);
  });

  // @spec DATA-NAME-012
  it('fails whitespace-only text against a minimum of one', () => {
    const schema = z.strictObject({ text: multilineText({ min: 1 }) });
    for (const raw of ['', ' ', '  \r\n\t  ', '\r\n\r\n']) {
      const result = validate(schema, { text: raw });
      expect(result.ok, JSON.stringify(raw)).toBe(false);
      expect(failingPaths(result)).toEqual(['text']);
      expectDisplayMessages(result.fields);
    }
  });

  // @spec DATA-NAME-012, DATA-DOMAIN-018
  it('lists a short multiline field together with the request\'s other failing paths', () => {
    const schema = z.strictObject({
      baseVersion: z.number().int(),
      reason: multilineText({ min: 10 }),
      items: z.array(z.strictObject({ note: multilineText({ min: 10 }) })),
    });
    const result = validate(schema, {
      baseVersion: 'one',
      reason: '   too short   ',
      items: [{ note: 'Long enough note.' }, { note: ' \r\n tiny \r\n ' }],
    });
    expect(result.ok).toBe(false);
    expect(failingPaths(result)).toEqual(['baseVersion', 'items.1.note', 'reason']);
    expectDisplayMessages(result.fields);
  });
});
