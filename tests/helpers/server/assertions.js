// Envelope and invariant assertions shared by server and API tests.
// Built on node:assert/strict so they work under any runner.
// @spec DATA-ERR-001, DATA-ERR-004, DATA-ERR-005, DATA-ERR-008, DATA-API-019, DATA-API-020, DATA-API-023, DATA-API-030, DATA-REPO-003

import assert from 'node:assert/strict';

const EM_DASH = String.fromCharCode(0x2014);
const STACK_RE = /\n\s+at\s|\bat\s+\S+\s+\(.*:\d+:\d+\)|\bat\s+(?:file:|node:)/;
const FILE_PATH_RE = /[A-Za-z]:[\\/][^\s"']+|(?:^|[\s"'(])\/(?:[\w.-]+\/)+[\w.-]+\.(?:c?js|mjs|ts|json)\b|\bnode_modules\b/;
const CODE_RE = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/;

function sortedKeys(value) {
  return Object.keys(value).sort();
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function headerOf(res, name) {
  const headers = res.headers ?? {};
  if (typeof headers.get === 'function') return headers.get(name);
  return headers[name.toLowerCase()] ?? headers[name];
}

/**
 * Asserts that no string in `value` (keys included) contains the em dash.
 * @param {unknown} value
 */
export function expectNoEmDash(value) {
  const seen = new Set();
  function walk(v, path) {
    if (typeof v === 'string') {
      assert.ok(!v.includes(EM_DASH), `Em dash found at ${path || '(root)'}: ${JSON.stringify(v)}`);
      return;
    }
    if (v === null || typeof v !== 'object' || seen.has(v)) return;
    seen.add(v);
    for (const [key, child] of Object.entries(v)) {
      assert.ok(!key.includes(EM_DASH), `Em dash found in key ${JSON.stringify(key)} at ${path || '(root)'}`);
      walk(child, path ? `${path}.${key}` : key);
    }
  }
  walk(value, '');
}

/**
 * Asserts the error envelope: exactly { error: { code, message, fields, details } },
 * details.requestId equal to the X-Request-Id header, no stack trace or file
 * path, no em dash.
 * @param {{ status: number, headers: object, body: any }} res
 * @param {{ status?: number, code?: string, fields?: string[] | object, details?: object, exactDetails?: boolean, requireSentenceEnd?: boolean }} [expected]
 *   fields: an array asserts the exact set of failing paths; an object asserts exact equality.
 *   details: each given key must deep-equal; exactDetails also forbids other keys besides requestId.
 *   error.message never carries a file path or stack trace, for every code (DATA-ERR-004, DATA-API-030).
 *   requireSentenceEnd: the message ends with . ! or ? (default true).
 * @returns {{ code: string, message: string, fields: object, details: object }}
 */
export function expectErrorEnvelope(
  res,
  { status, code, fields, details, exactDetails = false, requireSentenceEnd = true } = {},
) {
  if (status !== undefined) assert.equal(res.status, status, `Expected HTTP ${status}, got ${res.status}: ${JSON.stringify(res.body)}`);
  assert.ok(res.status >= 400, `Expected an error status, got ${res.status}`);
  assert.ok(isPlainObject(res.body), `Error body is not a JSON object: ${JSON.stringify(res.body)}`);
  assert.deepEqual(sortedKeys(res.body), ['error'], 'Error body must hold only "error".');
  const error = res.body.error;
  assert.ok(isPlainObject(error), 'error must be an object.');
  assert.deepEqual(sortedKeys(error), ['code', 'details', 'fields', 'message'], 'error must hold exactly code, message, fields, details.');

  assert.match(error.code, CODE_RE, 'error.code must be UPPER_SNAKE_CASE.');
  if (code !== undefined) assert.equal(error.code, code);

  assert.equal(typeof error.message, 'string');
  assert.ok(error.message.trim().length > 0, 'error.message must not be empty.');
  if (requireSentenceEnd) assert.match(error.message.trim(), /[.!?]$/, 'error.message must be a complete sentence.');
  assert.doesNotMatch(error.message, STACK_RE, 'error.message must not contain a stack trace.');
  assert.doesNotMatch(error.message, FILE_PATH_RE, 'error.message must not contain a file path.');
  assert.doesNotMatch(JSON.stringify(res.body), /"stack"\s*:/, 'The error body must not carry a stack.');

  assert.ok(isPlainObject(error.fields), 'error.fields must always be an object.');
  for (const [path, message] of Object.entries(error.fields)) {
    assert.equal(typeof message, 'string', `fields[${path}] must be a display message.`);
  }
  if (Array.isArray(fields)) assert.deepEqual(sortedKeys(error.fields), [...fields].sort(), 'Failing paths differ.');
  else if (fields !== undefined) assert.deepEqual(error.fields, fields);

  assert.ok(isPlainObject(error.details), 'error.details must always be an object.');
  const requestId = headerOf(res, 'x-request-id');
  assert.ok(requestId, 'Every response must carry X-Request-Id.');
  assert.equal(error.details.requestId, requestId, 'details.requestId must equal the X-Request-Id header.');
  if (details !== undefined) {
    for (const [key, value] of Object.entries(details)) assert.deepEqual(error.details[key], value, `details.${key} differs.`);
    if (exactDetails) assert.deepEqual(sortedKeys(error.details), [...new Set(['requestId', ...Object.keys(details)])].sort());
  }

  expectNoEmDash(res.body);
  return error;
}

function refKey(ref) {
  return `${ref.collection}/${ref.id}`;
}

function assertRef(ref, where) {
  assert.ok(isPlainObject(ref), `${where}: ref must be an object.`);
  assert.deepEqual(sortedKeys(ref), ['collection', 'id', 'version'], `${where}: ref must be { collection, id, version }.`);
  assert.equal(typeof ref.collection, 'string');
  assert.equal(typeof ref.id, 'string');
  assert.ok(Number.isInteger(ref.version) && ref.version >= 1, `${where}: version must be an integer >= 1.`);
}

function matchRefs(actual, expected, where) {
  const a = [...actual].sort((x, y) => refKey(x).localeCompare(refKey(y)));
  const e = [...expected].sort((x, y) => refKey(x).localeCompare(refKey(y)));
  assert.equal(a.length, e.length, `${where}: expected ${e.length} refs, got ${JSON.stringify(actual)}`);
  e.forEach((ref, i) => {
    for (const [key, value] of Object.entries(ref)) assert.deepEqual(a[i][key], value, `${where}[${i}].${key} differs.`);
  });
}

/**
 * Asserts a create or action success body:
 * { data, effects: { created, changed }, meta: { storeEpoch, storeRev, auditEventIds, idempotentReplay } }.
 * @param {{ status: number, headers: object, body: any }} res
 * @param {{ status?: number, primary?: { collection?: string, id?: string, version?: number }, created?: object[], changed?: object[], replay?: boolean }} [expected]
 *   created and changed are partial refs, compared as sets.
 */
export function expectActionEnvelope(res, { status = 200, primary, created, changed, replay = false } = {}) {
  assert.equal(res.status, status, `Expected HTTP ${status}, got ${res.status}: ${JSON.stringify(res.body)}`);
  assert.ok(isPlainObject(res.body), 'Action body must be a JSON object.');
  assert.deepEqual(sortedKeys(res.body), ['data', 'effects', 'meta'], 'Action body must hold exactly data, effects, meta.');

  const { data, effects, meta } = res.body;
  assert.ok(isPlainObject(effects), 'effects must be an object.');
  assert.deepEqual(sortedKeys(effects), ['changed', 'created'], 'effects must hold exactly created and changed.');
  assert.ok(Array.isArray(effects.created) && Array.isArray(effects.changed));
  effects.created.forEach((ref, i) => assertRef(ref, `effects.created[${i}]`));
  effects.changed.forEach((ref, i) => assertRef(ref, `effects.changed[${i}]`));

  assert.ok(isPlainObject(meta), 'meta must be an object.');
  assert.equal(typeof meta.storeEpoch, 'string');
  assert.ok(Number.isInteger(meta.storeRev) && meta.storeRev >= 0, 'meta.storeRev must be an integer.');
  assert.ok(Array.isArray(meta.auditEventIds), 'meta.auditEventIds must be an array.');
  for (const id of meta.auditEventIds) assert.match(id, /^AUD-[0-7][0-9A-HJKMNP-TV-Z]{25}$/);
  assert.equal(meta.idempotentReplay, replay, `meta.idempotentReplay must be ${replay}.`);

  if (primary !== undefined) {
    if (primary === null) assert.equal(data, null);
    else {
      assert.ok(isPlainObject(data), 'data must be the primary record.');
      if (primary.id !== undefined) assert.equal(data.id, primary.id);
      if (primary.version !== undefined) assert.equal(data.version, primary.version);
    }
  }
  if (created !== undefined) matchRefs(effects.created, created, 'effects.created');
  if (changed !== undefined) matchRefs(effects.changed, changed, 'effects.changed');
  if (status === 201) assert.ok(headerOf(res, 'location'), 'A create must answer with a Location header.');
  assert.ok(headerOf(res, 'x-request-id'), 'Every response must carry X-Request-Id.');
  expectNoEmDash(res.body);
  return res.body;
}

/**
 * Asserts a read body: { data: record, meta: { storeEpoch, storeRev } } or,
 * for a list, { data: [records], meta: { storeEpoch, storeRev, nextCursor, missing?, total?, excluded? } }.
 * @param {{ status: number, headers: object, body: any }} res
 * @param {{ status?: number, list?: boolean }} [expected] list defaults to Array.isArray(body.data)
 */
export function expectReadEnvelope(res, { status = 200, list } = {}) {
  assert.equal(res.status, status, `Expected HTTP ${status}, got ${res.status}: ${JSON.stringify(res.body)}`);
  assert.ok(isPlainObject(res.body), 'Read body must be a JSON object.');
  assert.deepEqual(sortedKeys(res.body), ['data', 'meta'], 'Read body must hold exactly data and meta.');
  const { data, meta } = res.body;
  const isList = list ?? Array.isArray(data);
  assert.ok(isPlainObject(meta), 'meta must be an object.');
  assert.equal(typeof meta.storeEpoch, 'string');
  assert.ok(Number.isInteger(meta.storeRev) && meta.storeRev >= 0, 'meta.storeRev must be an integer.');
  if (isList) {
    assert.ok(Array.isArray(data), 'A list read returns an array.');
    assert.ok('nextCursor' in meta, 'A list read carries meta.nextCursor.');
    assert.ok(meta.nextCursor === null || typeof meta.nextCursor === 'string', 'meta.nextCursor is a string or null.');
    const allowed = new Set(['storeEpoch', 'storeRev', 'nextCursor', 'missing', 'total', 'excluded']);
    for (const key of Object.keys(meta)) assert.ok(allowed.has(key), `Unexpected list meta key: ${key}`);
    if ('missing' in meta) assert.ok(Array.isArray(meta.missing), 'meta.missing must be an array.');
  } else {
    assert.ok(isPlainObject(data), 'A single read returns a record object.');
    assert.deepEqual(sortedKeys(meta), ['storeEpoch', 'storeRev'], 'A single read meta holds exactly storeEpoch and storeRev.');
  }
  assert.ok(headerOf(res, 'x-request-id'), 'Every response must carry X-Request-Id.');
  expectNoEmDash(res.body);
  return res.body;
}

/**
 * Asserts that obj and every object and array reachable from it are frozen.
 * @param {unknown} obj
 */
export function expectDeepFrozen(obj) {
  const seen = new Set();
  function walk(v, path) {
    if (v === null || typeof v !== 'object' || seen.has(v)) return;
    seen.add(v);
    assert.ok(Object.isFrozen(v), `Not frozen at ${path || '(root)'}`);
    for (const [key, child] of Object.entries(v)) walk(child, path ? `${path}.${key}` : key);
  }
  walk(obj, '');
}
