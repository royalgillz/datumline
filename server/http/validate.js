// Request validation for the HTTP pipeline (data-platform design, Module Map:
// server/http/validate.js; Shared Domain Module: Schema validation).
//
// validateRequest(schema, { body, query, headers }) -> { ok, value, fields }
// runs synchronously on the shared validate wrapper (zod 4.6.7), so no caller
// uses zod directly. Body failures keep their dotted paths, header failures
// are keyed header.<Name> in the header's canonical spelling, query failures
// query.<name>; every failing path across the three parts is listed.

import { validate } from '../../src/domain/schemas/validate.js';
import { AppError } from './errors.js';

/** True for a zod schema (anything the shared wrapper can run). */
function isSchema(value) {
  return Boolean(value) && typeof value === 'object' && typeof value.safeParse === 'function';
}

/**
 * Normalizes the schema argument: { body?, query?, headers? }, or a bare
 * schema, which is the body schema.
 */
function partsOf(schema) {
  if (isSchema(schema)) return { body: schema, query: undefined, headers: undefined };
  return { body: schema?.body, query: schema?.query, headers: schema?.headers };
}

/**
 * Picks the headers a header schema names, looked up case-insensitively
 * (Node hands over header names in lower case), keyed by the schema's
 * canonical spelling.
 */
function headerInput(headerSchema, headers) {
  const source = {};
  for (const [name, value] of Object.entries(headers ?? {})) {
    source[name.toLowerCase()] = Array.isArray(value) ? value.join(', ') : value;
  }
  const shape = headerSchema?.shape;
  if (!shape || typeof shape !== 'object') return source;
  const out = {};
  for (const name of Object.keys(shape)) {
    const value = source[name.toLowerCase()];
    if (value !== undefined) out[name] = value;
  }
  return out;
}

function prefixed(prefix, fields) {
  const out = {};
  for (const [path, message] of Object.entries(fields ?? {})) {
    out[path ? `${prefix}.${path}` : prefix] = message;
  }
  return out;
}

/**
 * Validates a request strictly against its schemas.
 * @param {object} schema { body?, query?, headers? }, each a strict zod schema, or a bare body schema
 * @param {{ body?: unknown, query?: object, headers?: object }} request
 * @returns {{ ok: boolean, value: { body: unknown, query: unknown, headers: unknown }, fields: Record<string, string> }}
 * @spec DATA-ERR-006, DATA-ERR-007, DATA-ERR-021, DATA-API-032, DATA-ENV-002
 */
export function validateRequest(schema, { body, query, headers } = {}) {
  const parts = partsOf(schema);
  const value = { body, query, headers };
  const fields = {};

  if (parts.body) {
    const result = validate(parts.body, body);
    if (result.ok) value.body = result.value;
    else Object.assign(fields, result.fields);
  }
  if (parts.headers) {
    const result = validate(parts.headers, headerInput(parts.headers, headers));
    if (result.ok) value.headers = result.value;
    else Object.assign(fields, prefixed('header', result.fields));
  }
  if (parts.query) {
    const result = validate(parts.query, query ?? {});
    if (result.ok) value.query = result.value;
    else Object.assign(fields, prefixed('query', result.fields));
  }

  return { ok: Object.keys(fields).length === 0, value, fields };
}

/**
 * Throws 422 VALIDATION_FAILED listing every failing path, or returns the
 * validated value.
 * @spec DATA-ERR-021
 */
export function assertValidRequest(schema, request) {
  const result = validateRequest(schema, request);
  if (!result.ok) {
    throw new AppError({
      code: 'VALIDATION_FAILED',
      status: 422,
      message: 'Some values need attention.',
      fields: result.fields,
    });
  }
  return result.value;
}
