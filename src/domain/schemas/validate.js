// DATA's schema validation wrapper over zod 4.6.7 (data-platform design,
// Shared Domain Module, "Schema validation"). Every caller validates through
// `validate(schema, value) -> { ok, value, fields }` and never uses zod
// directly:
//   - `ok` is true when the value conforms to the schema;
//   - `value` is the parsed value (defaults applied, multiline text
//     normalized); it is undefined when `ok` is false;
//   - `fields` maps every failing path, in the dotted form of the error
//     envelope (array indexes as numbers, `items.2.baseVersion`), to one
//     display message per path. Schemas are strict, so each unknown key is a
//     failing path of its own rather than a dropped key.
//
// `multilineText({ min, max })` is the schema of a multiline text field. It
// normalizes the text (Naming: `\r\n` becomes `\n`, leading and trailing
// whitespace is trimmed) before its length rules run, so `min` counts the
// trimmed text and `max` the normalized text.
//
// Pure module: zod is the one third-party import, and only files in this
// folder import it.
// @spec DATA-DOMAIN-017, DATA-DOMAIN-018, DATA-NAME-011, DATA-NAME-012
import { z } from 'zod';

/**
 * Validates `value` against a zod schema without throwing.
 * @spec DATA-DOMAIN-018
 * @param {import('zod').ZodType} schema
 * @param {unknown} value
 * @returns {{ ok: boolean, value: unknown, fields: Record<string, string> }}
 */
export function validate(schema, value) {
  // A per-parse error map supplies the display messages; a message a schema
  // declares itself (for example in a refinement) takes precedence over it.
  const result = schema.safeParse(value, { error: displayMessage });
  if (result.success) return { ok: true, value: result.data, fields: {} };
  return { ok: false, value: undefined, fields: fieldsOf(result.error.issues) };
}

/**
 * The schema of a multiline text field: a string normalized before its
 * length rules, so `min` counts the trimmed text and `max` the normalized text.
 * @spec DATA-NAME-011, DATA-NAME-012
 * @param {{ min?: number, max?: number }} [limits]
 * @returns {import('zod').ZodString}
 */
export function multilineText({ min, max } = {}) {
  let schema = z.string().overwrite(normalizeMultilineText);
  if (min !== undefined) schema = schema.min(min);
  if (max !== undefined) schema = schema.max(max);
  return schema;
}

/**
 * Multiline text as stored: `\r\n` turned into `\n`, ends trimmed.
 * @param {string} text
 * @returns {string}
 */
export function normalizeMultilineText(text) {
  return text.replace(/\r\n/g, '\n').trim();
}

/**
 * The dotted form of an issue path: segments joined with `.`, array indexes
 * written as numbers. The root of the value is the empty string.
 * @param {ReadonlyArray<PropertyKey>} path
 * @returns {string}
 */
export function dottedPath(path) {
  return path.map((segment) => (typeof segment === 'symbol' ? segment.description ?? '' : String(segment))).join('.');
}

/** Builds the fields map: every failing path once, its first message kept. */
function fieldsOf(issues) {
  const fields = {};
  const add = (path, message) => {
    const key = dottedPath(path);
    if (Object.hasOwn(fields, key)) return;
    Object.defineProperty(fields, key, { value: message, enumerable: true, writable: true, configurable: true });
  };
  for (const issue of issues) {
    if (issue.code === 'unrecognized_keys') {
      for (const key of issue.keys) add([...issue.path, key], issue.message);
    } else {
      add(issue.path, issue.message);
    }
  }
  return fields;
}

const TYPE_MESSAGES = {
  string: 'Must be text.',
  number: 'Must be a number.',
  int: 'Must be a whole number.',
  bigint: 'Must be a whole number.',
  boolean: 'Must be true or false.',
  object: 'Must be an object.',
  array: 'Must be a list.',
  date: 'Must be a date.',
  null: 'Must be empty.',
};

/** Display message for a zod issue: a complete, plain sentence. */
function displayMessage(issue) {
  switch (issue.code) {
    case 'invalid_type':
      if (issue.input === undefined) return 'This field is required.';
      return TYPE_MESSAGES[issue.expected] ?? 'This value has the wrong type.';
    case 'too_small':
      return tooSmallMessage(issue);
    case 'too_big':
      return tooBigMessage(issue);
    case 'invalid_format':
      return formatMessage(issue);
    case 'invalid_value':
      return 'Must be one of the allowed values.';
    case 'unrecognized_keys':
      return 'This field is not allowed.';
    case 'not_multiple_of':
      return `Must be a multiple of ${issue.divisor}.`;
    case 'invalid_union':
      return 'This value does not match any allowed form.';
    case 'invalid_key':
      return 'This value has a key that is not allowed.';
    case 'invalid_element':
      return 'This value has an entry that is not allowed.';
    default:
      return 'This value is not valid.';
  }
}

function plural(n, one, many) {
  return Number(n) === 1 ? one : many;
}

function tooSmallMessage({ origin, minimum, inclusive }) {
  const min = Number(minimum);
  switch (origin) {
    case 'string':
      if (min <= 1) return 'This field is required.';
      return `Must be at least ${min} ${plural(min, 'character', 'characters')}.`;
    case 'number':
    case 'int':
    case 'bigint':
      return inclusive ? `Must be ${minimum} or more.` : `Must be more than ${minimum}.`;
    case 'array':
    case 'set':
      return `Must have at least ${min} ${plural(min, 'entry', 'entries')}.`;
    case 'date':
      return 'This date is too early.';
    default:
      return 'This value is too small.';
  }
}

function tooBigMessage({ origin, maximum, inclusive }) {
  const max = Number(maximum);
  switch (origin) {
    case 'string':
      return `Must be at most ${max} ${plural(max, 'character', 'characters')}.`;
    case 'number':
    case 'int':
    case 'bigint':
      return inclusive ? `Must be ${maximum} or less.` : `Must be less than ${maximum}.`;
    case 'array':
    case 'set':
      return `Must have at most ${max} ${plural(max, 'entry', 'entries')}.`;
    case 'date':
      return 'This date is too late.';
    default:
      return 'This value is too large.';
  }
}

function formatMessage({ format }) {
  switch (format) {
    case 'email':
      return 'Must be a valid email address.';
    case 'uuid':
    case 'guid':
      return 'Must be a valid UUID.';
    case 'datetime':
      return 'Must be an ISO 8601 date and time.';
    case 'date':
      return 'Must be a date in the form YYYY-MM-DD.';
    case 'time':
      return 'Must be a time of day.';
    default:
      return 'This value has an invalid format.';
  }
}
