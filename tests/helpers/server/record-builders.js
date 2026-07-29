// Builders for store documents and records used by server and API tests.
// buildDocument starts from the repository's own emptyDocument, so a test
// store is valid by construction; corruptDocument derives the broken stores
// that startup validation must classify.
// Test data only: every name below is fictional and no record holds PHI.
// @spec DATA-STORE-002, DATA-START-002, DATA-START-004, DATA-START-005, DATA-START-006, DATA-START-007, DATA-START-009

import { createHash, randomUUID } from 'node:crypto';

import { emptyDocument } from '../../../server/repo/memory-store.js';
import { CURRENT_SCHEMA_VERSION } from '../../../server/repo/migrations/index.js';
import { START_ISO } from './timings.js';
import { testUlid } from './seeded-random.js';

/** A fixed, valid storeEpoch ULID for built documents. */
export const TEST_STORE_EPOCH = '01JA4M2Q7X9K3T5V8B0C6D1E2F';

/** The program code fixture records use. */
export const TEST_PROGRAM_CODE = 'HAVEN';

const USERS_MS = Date.parse('2026-01-01T00:00:00.000Z');

function userId(n) {
  return `USR-${testUlid(n, USERS_MS)}`;
}

/**
 * Stub IAM users (fictional test accounts, one per role plus edge cases).
 * They live in the stub IAM, not in the store, unless a test inserts them.
 */
export const TEST_USERS = Object.freeze(
  [
    { key: 'admin', id: userId(1), name: 'Test Administrator', role: 'administrator', programCodes: [], status: 'active' },
    { key: 'qas', id: userId(2), name: 'Test QAS', role: 'qas', programCodes: [TEST_PROGRAM_CODE], status: 'active' },
    { key: 'qaLead', id: userId(3), name: 'Test QA Lead', role: 'qa_lead', programCodes: [TEST_PROGRAM_CODE], status: 'active' },
    { key: 'opsPersonnel', id: userId(4), name: 'Test Ops Personnel', role: 'ops_personnel', programCodes: [TEST_PROGRAM_CODE], status: 'active' },
    { key: 'opsLead', id: userId(5), name: 'Test Ops Lead', role: 'ops_lead', programCodes: [TEST_PROGRAM_CODE], status: 'active' },
    { key: 'director', id: userId(6), name: 'Test Program Director', role: 'program_director', programCodes: [TEST_PROGRAM_CODE], status: 'active' },
    { key: 'outsider', id: userId(7), name: 'Test Outside QAS', role: 'qas', programCodes: ['OTHER'], status: 'active' },
    { key: 'inactive', id: userId(8), name: 'Test Inactive QAS', role: 'qas', programCodes: [TEST_PROGRAM_CODE], status: 'inactive' },
  ].map((u) => Object.freeze({ ...u, programCodes: Object.freeze([...u.programCodes]) })),
);

/** TEST_USERS keyed by `key`. */
export const TEST_USER = Object.freeze(Object.fromEntries(TEST_USERS.map((u) => [u.key, u])));

let seq = 0;
let recordSeq = 0;

/** A deterministic `<PREFIX>-<ULID>` ID, unique within this test process. */
export function nextTestId(prefix) {
  seq += 1;
  return `${prefix}-${testUlid(seq)}`;
}

/** Restarts the builder ID sequence (call in beforeEach for stable IDs). */
export function resetBuilderIds() {
  seq = 0;
  recordSeq = 0;
}

function envelope(overrides, { softDelete }) {
  return {
    version: 1,
    createdAtIso: START_ISO,
    createdByUserId: null,
    updatedAtIso: START_ISO,
    updatedByUserId: null,
    ...(softDelete ? { deleted: null } : {}),
    ...overrides,
  };
}

/**
 * A valid schemaVersion 1 store document built on emptyDocument, with the
 * fixture component's collections added.
 * @param {object} [overrides] top-level keys to set; `meta` is merged
 * @param {{ fixtureCollections?: boolean, evaluations?: boolean }} [options]
 */
export function buildDocument(overrides = {}, { fixtureCollections = true, evaluations = false } = {}) {
  const storeEpoch = overrides.meta?.storeEpoch ?? TEST_STORE_EPOCH;
  const doc = structuredClone(emptyDocument({ storeEpoch, nowIso: START_ISO }));
  if (fixtureCollections) {
    doc.widgets ??= [];
    doc.gadgets ??= [];
  }
  if (evaluations) doc.evaluations ??= [];
  for (const [key, value] of Object.entries(overrides)) {
    doc[key] = key === 'meta' ? { ...doc.meta, ...value } : structuredClone(value);
  }
  return doc;
}

/**
 * A stored fixture widget (collection `widgets`) with a complete envelope.
 * @param {object} [overrides]
 */
export function buildWidget(overrides = {}) {
  const id = overrides.id ?? nextTestId('WID');
  recordSeq += 1;
  const n = recordSeq;
  return envelope(
    {
      id,
      code: `W${String(n).padStart(3, '0')}`,
      name: `Widget ${n}`,
      status: 'draft',
      programCode: TEST_PROGRAM_CODE,
      parentWidgetId: null,
      tags: [],
      notes: [],
      stages: [{ id: nextTestId('WST'), name: 'draft', startedAtIso: START_ISO, completedAtIso: null }],
      ...overrides,
    },
    { softDelete: true },
  );
}

/**
 * A stored fixture gadget (collection `gadgets`, not soft-deletable).
 * @param {object} [overrides]
 */
export function buildGadget(overrides = {}) {
  const id = overrides.id ?? nextTestId('GAD');
  recordSeq += 1;
  return envelope({ id, name: `Gadget ${recordSeq}`, widgetId: null, ...overrides }, { softDelete: false });
}

/**
 * A stored audit event (collection `auditEvents`).
 * @param {object} [overrides]
 */
export function buildAuditEvent(overrides = {}) {
  return {
    id: nextTestId('AUD'),
    atIso: START_ISO,
    actorUserId: null,
    actorRole: null,
    actorNameSnapshot: 'System',
    source: 'system',
    jobName: null,
    requestId: null,
    action: 'widget.created',
    entityType: 'widget',
    entityId: nextTestId('WID'),
    programCode: TEST_PROGRAM_CODE,
    reason: null,
    details: {},
    ...overrides,
  };
}

/** SHA-256 hex of a string, as the idempotency fingerprint uses. */
export function sha256Hex(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/**
 * A stored idempotency record (collection `idempotencyRecords`).
 * @param {object} [overrides]
 */
export function buildIdempotencyRecord(overrides = {}) {
  const primary = overrides.primary ?? buildChangeRef();
  return {
    id: nextTestId('IDK'),
    userId: TEST_USER.admin.id,
    key: randomUUID(),
    method: 'POST',
    path: '/api/widgets',
    bodyHash: sha256Hex('{}'),
    status: 201,
    primary,
    effects: { created: primary ? [primary] : [], changed: [] },
    createdAtIso: START_ISO,
    ...overrides,
  };
}

/**
 * A change ref `{ collection, id, version }` (add `op` through overrides for
 * a live `change` event ref).
 * @param {object} [overrides]
 */
export function buildChangeRef(overrides = {}) {
  return { collection: 'widgets', id: overrides.id ?? nextTestId('WID'), version: 1, ...overrides };
}

/** Kinds accepted by corruptDocument. */
export const CORRUPTION_KINDS = Object.freeze([
  'duplicateIds',
  'badIdFormat',
  'missingCollection',
  'badEnvelope',
  'noEpoch',
  'danglingRef',
  'unknownKey',
  'oldSchema',
  'newSchema',
]);

/**
 * A store document broken in one named way. The first seven rows of
 * DATA-START-007 are blocking; danglingRef and unknownKey are warnings
 * (DATA-START-009); oldSchema and newSchema hit DATA-START-005 and 006.
 * @param {'duplicateIds'|'badIdFormat'|'missingCollection'|'badEnvelope'|'noEpoch'|'danglingRef'|'unknownKey'|'oldSchema'|'newSchema'} kind
 */
export function corruptDocument(kind) {
  const a = buildWidget();
  const b = buildWidget();
  const doc = buildDocument({ widgets: [a, b] });
  switch (kind) {
    case 'duplicateIds':
      doc.widgets[1].id = a.id;
      break;
    case 'badIdFormat':
      doc.widgets[0].id = 'WID-not-a-ulid';
      break;
    case 'missingCollection':
      delete doc.idempotencyRecords;
      break;
    case 'badEnvelope':
      doc.widgets[0].version = 0;
      doc.widgets[0].createdAtIso = 'yesterday';
      break;
    case 'noEpoch':
      delete doc.meta.storeEpoch;
      break;
    case 'danglingRef':
      doc.widgets[0].parentWidgetId = nextTestId('WID');
      break;
    case 'unknownKey':
      doc.legacyNotes = [];
      break;
    case 'oldSchema':
      doc.schemaVersion = CURRENT_SCHEMA_VERSION - 1;
      break;
    case 'newSchema':
      doc.schemaVersion = CURRENT_SCHEMA_VERSION + 1;
      break;
    default:
      throw new TypeError(`Unknown corruption kind: ${kind}. Use one of ${CORRUPTION_KINDS.join(', ')}.`);
  }
  return doc;
}
