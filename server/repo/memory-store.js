// The memory store and the new-store document (data-platform design:
// Repository interface, Document layout; Module Map
// `server/repo/memory-store.js`).
//
// createMemoryStore offers the JSON store's load() and write(document) over a
// document held in memory, for tests and the seed generator. It keeps its own
// copy, so neither the caller's object nor a frozen snapshot is shared.
// emptyDocument builds a new schemaVersion 1 store: the Document layout keys,
// the evaluation sequence at 1000, the settings singleton (ID `settings`,
// version 1, no section saved) and an empty array per named collection.
// @spec DATA-REPO-002, DATA-STORE-002, DATA-STORE-005, DATA-STORE-010, DATA-STORE-027, DATA-ID-002, DATA-ID-011, DATA-MIGRATE-001

import { FIRST_EVALUATION_LAST_NUMBER } from './ids.js';
import { CURRENT_SCHEMA_VERSION } from './migrations/index.js';

/** The organization of the pilot store, reserved for later multi-client separation. */
export const DEFAULT_ORGANIZATION_ID = 'org-1';

/**
 * Creates a memory store.
 * @param {object} document the starting document
 * @returns {{ load: () => Promise<object>, write: (document: object) => Promise<void> }}
 */
// @spec DATA-REPO-002
export function createMemoryStore(document) {
  let current = structuredClone(document);

  /** Resolves to a copy of the last document written (or the starting one). */
  async function load() {
    return structuredClone(current);
  }

  /** Replaces the held document with a copy of `next`. */
  async function write(next) {
    current = structuredClone(next);
  }

  return { load, write };
}

/**
 * A new, empty store document.
 * @param {{ storeEpoch: string, nowIso: string, collections?: string[] }} options
 * @returns {object}
 */
// @spec DATA-STORE-002, DATA-STORE-027, DATA-ID-002, DATA-MIGRATE-001
export function emptyDocument({ storeEpoch, nowIso, collections = [] } = {}) {
  const createdAtIso = new Date(nowIso).toISOString();
  const document = {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    storeRev: 0,
    meta: {
      storeEpoch,
      createdAtIso,
      lastCommitAtIso: null,
      organizationId: DEFAULT_ORGANIZATION_ID,
      origin: null,
    },
    sequences: { evaluation: { lastNumber: FIRST_EVALUATION_LAST_NUMBER } },
    migrations: [],
    idempotencyRecords: [],
    auditEvents: [],
    settings: [
      {
        id: 'settings',
        version: 1,
        createdAtIso,
        createdByUserId: null,
        updatedAtIso: createdAtIso,
        updatedByUserId: null,
      },
    ],
  };
  for (const name of collections ?? []) document[name] ??= [];
  return document;
}
