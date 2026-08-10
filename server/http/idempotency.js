// Idempotency of creates and actions (data-platform design, Repository and
// JSON Store: Idempotency; Check order step 6; Module Map:
// server/http/idempotency.js).
//
// A key is scoped by user, (userId, Idempotency-Key). The fingerprint is the
// method, the path and the SHA-256 of the canonical JSON body. While a
// request runs its key is held in an in-memory in-flight map; a completed
// request's idempotency record is written by the unit of work in the
// committing transaction (repo.transact options.idempotency), so this module
// only reads records: lookup, conflict and replay.

import { createHash } from 'node:crypto';

import { collectionFromPath, locationFor, toRef } from './envelope.js';
import { AppError } from './errors.js';

const IDEMPOTENCY_COLLECTION = 'idempotencyRecords';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The path of an import commit (MDATA's kinds and IAM's users kind). */
const IMPORT_COMMIT_PATH = /^\/api\/[^/]+\/actions\/importCommit$/;

/**
 * JSON text with object keys sorted at every depth, array order kept and no
 * whitespace. Values JSON cannot hold follow JSON.stringify (undefined object
 * members are left out, undefined array entries and non-finite numbers
 * become null).
 * @param {unknown} value
 * @returns {string}
 * @spec DATA-IDEM-002
 */
export function canonicalJson(value) {
  if (value !== null && typeof value === 'object' && typeof value.toJSON === 'function') return canonicalJson(value.toJSON());
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined || typeof item === 'function' ? 'null' : canonicalJson(item))).join(',')}]`;
  }
  if (value !== null && typeof value === 'object') {
    const members = [];
    for (const key of Object.keys(value).sort()) {
      const item = value[key];
      if (item === undefined || typeof item === 'function') continue;
      members.push(`${JSON.stringify(key)}:${canonicalJson(item)}`);
    }
    return `{${members.join(',')}}`;
  }
  if (value === undefined) return 'null';
  return JSON.stringify(value);
}

/**
 * The request fingerprint: the method, the path and the SHA-256 hex of the
 * canonical JSON body.
 * @param {string} method
 * @param {string} path
 * @param {unknown} body
 * @returns {{ method: string, path: string, bodyHash: string }}
 * @spec DATA-IDEM-002
 */
export function fingerprint(method, path, body) {
  const bodyHash = createHash('sha256').update(canonicalJson(body ?? null), 'utf8').digest('hex');
  return { method: String(method).toUpperCase(), path: String(path), bodyHash };
}

/**
 * The Idempotency-Key header of a create or action (Check order step 6): a
 * missing or malformed key is 422 VALIDATION_FAILED at
 * header.Idempotency-Key.
 * @param {Record<string, string | string[] | undefined>} headers Node's lower-case header object
 * @returns {string}
 * @spec DATA-CHECK-006
 */
export function requireIdempotencyKey(headers) {
  const raw = headers?.['idempotency-key'];
  const key = typeof raw === 'string' ? raw.trim() : '';
  if (!key) {
    throw new AppError({
      code: 'VALIDATION_FAILED',
      status: 422,
      message: 'This change needs an Idempotency-Key header. Reload the page and try again.',
      fields: { 'header.Idempotency-Key': 'Send an Idempotency-Key header with a new UUID for each change.' },
    });
  }
  if (!UUID.test(key)) {
    throw new AppError({
      code: 'VALIDATION_FAILED',
      status: 422,
      message: 'The Idempotency-Key header is not a UUID. Reload the page and try again.',
      fields: { 'header.Idempotency-Key': 'Use a UUID as the Idempotency-Key.' },
    });
  }
  return key;
}

function holdKey(userId, key) {
  return `${userId}\u0000${key}`;
}

async function listRecords(repo) {
  const result = await repo.list(IDEMPOTENCY_COLLECTION, {});
  if (Array.isArray(result)) return result;
  return result?.items ?? result?.data ?? [];
}

function inProgress() {
  return new AppError({
    code: 'REQUEST_IN_PROGRESS',
    status: 409,
    message: 'This change is still being saved. Try again in a moment.',
  });
}

function conflict(record) {
  return new AppError({
    code: 'IDEMPOTENCY_CONFLICT',
    status: 409,
    message: 'This request reused the key of a different request. Start the change again.',
    details: { originalPath: record.path },
  });
}

/**
 * The idempotency service of one server.
 * @param {{ repo: object }} options
 * @spec DATA-IDEM-001, DATA-IDEM-003, DATA-IDEM-006, DATA-IDEM-009, DATA-IDEM-012, DATA-IDEM-020
 */
export function createIdempotency({ repo }) {
  /** In-flight keys: holdKey(userId, key) -> { method, path, bodyHash }. */
  const inFlight = new Map();

  /**
   * Looks the key up for this user. Resolves to { kind: "new" }, holding the
   * key in flight until finish, or to { kind: "replay", record } for a
   * completed request with the same fingerprint. Throws REQUEST_IN_PROGRESS
   * while the key is held and IDEMPOTENCY_CONFLICT for a completed request
   * with another method, path or body.
   * @spec DATA-IDEM-001, DATA-IDEM-002, DATA-IDEM-003, DATA-IDEM-006, DATA-ERR-017, DATA-ERR-018
   */
  async function begin({ userId, key, method, path, body }) {
    const hold = holdKey(userId, key);
    if (inFlight.has(hold)) throw inProgress();
    const fp = fingerprint(method, path, body);
    // Hold before the first await, so a concurrent retry sees the key as in progress.
    inFlight.set(hold, fp);
    let record;
    try {
      record = (await listRecords(repo)).find((r) => r.userId === userId && r.key === key);
    } catch (error) {
      inFlight.delete(hold);
      throw error;
    }
    if (!record) return { kind: 'new' };
    inFlight.delete(hold);
    if (record.method !== fp.method || record.path !== fp.path || record.bodyHash !== fp.bodyHash) throw conflict(record);
    return { kind: 'replay', record };
  }

  /**
   * Releases the in-flight hold of a key (after the request committed, failed
   * or, for a per-item bulk request, after its last transaction).
   * @spec DATA-IDEM-003, DATA-IDEM-008, DATA-IDEM-009
   */
  function finish({ userId, key }) {
    inFlight.delete(holdKey(userId, key));
  }

  /** True while the key is held in flight. */
  function isInFlight({ userId, key }) {
    return inFlight.has(holdKey(userId, key));
  }

  async function currentProjection(collection, id, actor, project) {
    const record = await repo.get(collection, id);
    if (!record) return null;
    return project ? project(collection, record, actor, {}) : record;
  }

  /**
   * The response for a completed request: the recorded status and effects,
   * data as the current projection of the primary record (for an import, of
   * every record in effects.created and then effects.changed, in the
   * original order), the recorded responseData for a request whose
   * subject is not a store record, or the recorded per-item outcomes with
   * each applied item's current projection; meta.idempotentReplay true.
   * Resolves to { status, body, headers }; headers carries Location for a
   * replayed create.
   * @param {object} record an idempotencyRecords entry
   * @param {{ actor: object, project: (collection: string, record: object, actor: object, context: object) => object }} options
   * @spec DATA-IDEM-006, DATA-IDEM-007, DATA-IDEM-012, DATA-IDEM-020, MDATA-IMPORT-021
   */
  async function replay(record, { actor, project } = {}) {
    const position = await Promise.all([repo.storeEpoch(), repo.storeRev()]);
    const meta = { storeEpoch: position[0], storeRev: position[1], auditEventIds: [], idempotentReplay: true };
    const status = record.status ?? 200;

    if (Array.isArray(record.results)) {
      const collection = collectionOfActionPath(record.path);
      const results = [];
      for (const entry of record.results) {
        if (entry.outcome === 'applied') {
          const current = collection ? await currentProjection(collection, entry.id, actor, project) : null;
          results.push({ id: entry.id, outcome: entry.outcome, record: current });
        } else {
          results.push({ ...entry });
        }
      }
      return { status, body: { data: { results }, meta }, headers: {} };
    }

    const effects = {
      created: (record.effects?.created ?? []).map(toRef),
      changed: (record.effects?.changed ?? []).map(toRef),
    };
    let data = null;
    const headers = {};
    if (record.primary) {
      data = await currentProjection(record.primary.collection, record.primary.id, actor, project);
      if (status === 201) headers.Location = locationFor(record.primary.collection, record.primary.id);
    } else if (IMPORT_COMMIT_PATH.test(String(record.path ?? ''))) {
      // An import's records as they are now, created then merged, in the original order (G238).
      data = [];
      for (const ref of [...effects.created, ...effects.changed]) data.push(await currentProjection(ref.collection, ref.id, actor, project));
    } else if (Object.hasOwn(record, 'responseData')) {
      data = record.responseData;
    } else if (effects.created.length > 0) {
      data = [];
      for (const ref of effects.created) data.push(await currentProjection(ref.collection, ref.id, actor, project));
    }
    return { status, body: { data, effects, meta }, headers };
  }

  return { begin, finish, replay, isInFlight };
}

/** The store collection named by a /api/<collection>/... path. */
function collectionOfActionPath(path) {
  const match = /^\/api\/([^/]+)/.exec(String(path ?? ''));
  return match ? collectionFromPath(match[1]) : null;
}
