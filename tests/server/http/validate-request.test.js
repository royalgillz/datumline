// @vitest-environment node
//
// Unit tests for server/http/validate.js: validateRequest(schema, { body,
// query, headers }) -> { ok, value, fields }, built on the shared validate
// wrapper (zod 4.6.7). Strict body schemas, every failing path, dotted paths
// with numeric array indexes, header.<Name> and query.<name> paths.
//
// Expected values come from docs/intent/data-platform/data-platform-design.md
// (Error envelope; Shared Domain Module, Schema validation) and the DATA-ERR
// and DATA-API specs.
//
// Module contract this file relies on (data-platform design, Module Map), read in requestSchema below:
// the schema argument is { body?, query?, headers? }, each a zod schema for
// that part of the request. Header schema keys carry the header's canonical
// spelling (the spelling used in `header.<Name>`), and header lookup is
// case-insensitive, because Node hands over header names in lower case.

import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { validateRequest } from '../../../server/http/validate.js';
import { expectNoEmDash } from '../../helpers/server/assertions.js';

const KEY = '3b241101-e2bb-4255-8caf-4136c566a962';

/** The only place the request schema shape is assumed. */
function requestSchema({ body, query, headers }) {
  return { body, query, headers };
}

const itemSchema = z.strictObject({ id: z.string().min(1), baseVersion: z.number().int() });

const actionSchema = requestSchema({
  body: z.strictObject({
    baseVersion: z.number().int(),
    name: z.string().min(1).max(100),
    items: z.array(itemSchema).optional(),
    content: z
      .strictObject({
        results: z.record(z.string(), z.strictObject({ rating: z.number().int().min(1).max(5), comment: z.string().min(1) })),
      })
      .optional(),
  }),
  query: z.object({ limit: z.coerce.number().int().min(1).max(200).optional() }),
  headers: z.object({ 'Idempotency-Key': z.uuid() }),
});

function validInput(overrides = {}) {
  return {
    body: { baseVersion: 1, name: 'Widget one', ...(overrides.body ?? {}) },
    query: overrides.query ?? {},
    headers: overrides.headers ?? { 'idempotency-key': KEY, 'content-type': 'application/json' },
  };
}

function expectDisplayMessages(fields) {
  for (const [path, message] of Object.entries(fields)) {
    expect(typeof message, `fields[${path}]`).toBe('string');
    expect(message.trim().length, `fields[${path}] must not be empty`).toBeGreaterThan(0);
  }
  expectNoEmDash(fields);
}

describe('validateRequest', () => {
  // @spec DATA-ERR-021
  it('accepts a conforming request with ok true and empty fields', () => {
    const result = validateRequest(actionSchema, validInput({ query: { limit: '20' } }));
    expect(result.ok).toBe(true);
    expect(result.fields).toEqual({});
    expect(result.value.body).toEqual({ baseVersion: 1, name: 'Widget one' });
  });

  // @spec DATA-ERR-006
  it('keys body failures by dotted path with array indexes as numbers', () => {
    const result = validateRequest(
      actionSchema,
      validInput({
        body: {
          items: [
            { id: 'WID-1', baseVersion: 1 },
            { id: 'WID-2', baseVersion: 2 },
            { id: 'WID-3' },
          ],
          content: { results: { L3: { rating: 2, comment: '' } } },
        },
      }),
    );
    expect(result.ok).toBe(false);
    expect(Object.keys(result.fields).sort()).toEqual(['content.results.L3.comment', 'items.2.baseVersion']);
    expectDisplayMessages(result.fields);
  });

  // @spec DATA-ERR-006
  it('keys a missing or invalid header as header.<Name> in its canonical spelling', () => {
    const missing = validateRequest(actionSchema, validInput({ headers: { 'content-type': 'application/json' } }));
    expect(missing.ok).toBe(false);
    expect(Object.keys(missing.fields)).toEqual(['header.Idempotency-Key']);

    const invalid = validateRequest(actionSchema, validInput({ headers: { 'idempotency-key': 'not-a-uuid' } }));
    expect(invalid.ok).toBe(false);
    expect(Object.keys(invalid.fields)).toEqual(['header.Idempotency-Key']);
    expectDisplayMessages(invalid.fields);
  });

  // @spec DATA-ERR-006
  it('keys an invalid query parameter as query.<name>', () => {
    for (const limit of ['abc', '0', '201', '2.5']) {
      const result = validateRequest(actionSchema, validInput({ query: { limit } }));
      expect(result.ok, `limit=${limit}`).toBe(false);
      expect(Object.keys(result.fields), `limit=${limit}`).toEqual(['query.limit']);
    }
  });

  // @spec DATA-ERR-007
  it('lists every failing path across body, headers and query, not only the first', () => {
    const result = validateRequest(actionSchema, {
      body: { baseVersion: '1', name: '', items: [{ id: '', baseVersion: 1 }, { id: 'WID-2', baseVersion: 1.5 }] },
      query: { limit: 'many' },
      headers: { 'content-type': 'application/json' },
    });
    expect(result.ok).toBe(false);
    expect(Object.keys(result.fields).sort()).toEqual(
      ['baseVersion', 'header.Idempotency-Key', 'items.0.id', 'items.1.baseVersion', 'name', 'query.limit'].sort(),
    );
    expectDisplayMessages(result.fields);
  });

  // @spec DATA-ERR-007, DATA-ERR-021
  it('lists a missing required body field at its path along with the other failures', () => {
    const result = validateRequest(actionSchema, { body: {}, query: {}, headers: { 'idempotency-key': KEY } });
    expect(result.ok).toBe(false);
    expect(Object.keys(result.fields).sort()).toEqual(['baseVersion', 'name']);
  });

  // @spec DATA-API-032
  it('rejects an unknown top-level body field at its own path and never drops it silently', () => {
    const result = validateRequest(actionSchema, validInput({ body: { color: 'blue' } }));
    expect(result.ok).toBe(false);
    expect(Object.keys(result.fields)).toEqual(['color']);
    expectDisplayMessages(result.fields);
  });

  // @spec DATA-API-032, DATA-ERR-006
  it('rejects unknown nested fields at their dotted paths', () => {
    const result = validateRequest(
      actionSchema,
      validInput({
        body: {
          items: [{ id: 'WID-1', baseVersion: 1, extra: true }],
          content: { results: { L1: { rating: 4, comment: 'Clear greeting.', score: 4 } } },
        },
      }),
    );
    expect(result.ok).toBe(false);
    expect(Object.keys(result.fields).sort()).toEqual(['content.results.L1.score', 'items.0.extra']);
  });

  // @spec DATA-API-032, DATA-ERR-007
  it('reports an unknown field together with the other failing paths', () => {
    const result = validateRequest(actionSchema, validInput({ body: { name: '', version: 2, id: 'WID-1' } }));
    expect(result.ok).toBe(false);
    expect(Object.keys(result.fields).sort()).toEqual(['id', 'name', 'version']);
  });
});
