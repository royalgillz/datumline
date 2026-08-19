// Startup validation and the validation severity table (data-platform
// design: Startup validation and unavailable mode, Validation severity; Module
// Map `server/repo/validate-store.js`, Module contracts > Validation findings).
//
// structuralFindings checks the store shape DATA owns: schemaVersion, the
// Document layout keys, required collections, record IDs and their format,
// envelopes and storeEpoch, plus dangling references and unknown top-level
// keys. Each finding carries one of STRUCTURAL_FINDING_CODES; the data
// component registers one validation entry per code, with its startup
// severity, through platform.validation (server/components/data.js), so the
// severity of every finding, DATA's included, comes from the one severity
// table. runValidation runs every registered check, DATA's first, calls each
// as check(document, context) with context.readSiblingFile, and stamps every
// finding with its code, owner and the severity for the mode: the registered
// startup severity in `startup` mode, `blocking` for every finding in
// `strict` mode (seed final validation, store:restore). A document that is
// not an object, or whose schemaVersion is not the current one, stops
// validation after DATA's checks.
// @spec DATA-START-005, DATA-START-006, DATA-START-007, DATA-START-009, DATA-START-014, DATA-START-015, DATA-START-016, DATA-START-017, DATA-START-019, DATA-LOCK-007

import {
  collectionCatalog,
  DOCUMENT_FIELDS,
  idMatchesKind,
  isIsoInstant,
  REQUIRED_COLLECTIONS,
  valuesAtPath,
} from './catalog.js';
import { BASELINE_SCHEMA_VERSION, CURRENT_SCHEMA_VERSION } from './migrations/index.js';

const ULID_RE = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/;

/**
 * DATA's structural finding codes. Their startup severities are registered by
 * the data component in the validation severity table, not held here.
 */
export const STRUCTURAL_FINDING_CODES = Object.freeze([
  'DATA_SCHEMA_VERSION',
  'DATA_STORE_SHAPE',
  'DATA_MISSING_COLLECTION',
  'DATA_DUPLICATE_ID',
  'DATA_INVALID_ID',
  'DATA_INVALID_ENVELOPE',
  'DATA_DANGLING_REFERENCE',
  'DATA_UNKNOWN_KEY',
]);

/** How many problems an unavailable-mode reason lists (DATA-START-007). */
export const MAX_LISTED_PROBLEMS = 20;

// --- operator messages ------------------------------------------------------

/** DATA-START-002: the operator reason (GET /api/health and the log). */
export function missingStoreMessage(dataPath) {
  return `No data store at ${dataPath}. Stop the server, then run \`npm run seed\` to create the pilot store.`;
}

/** DATA-START-012: the missing-store message the 503 responses carry, with no file path. */
export const MISSING_STORE_DISPLAY_MESSAGE = 'No data store was found. Stop the server, then run `npm run seed` to create the pilot store.';

/** DATA-START-004: names the newest backup that parses, when there is one. */
export function corruptStoreMessage(backup) {
  const name = typeof backup === 'string' ? backup : (backup?.name ?? null);
  if (!name) {
    return 'The data store file is not valid JSON and no backup parses. Stop the server, then run `npm run seed -- --force` to create a new pilot store.';
  }
  return `The data store file is not valid JSON. The newest backup that parses is ${name}. Stop the server, then run \`npm run store:restore -- ${name}\` to restore it.`;
}

/**
 * The command an older store needs: `npm run store:migrate` from the
 * baseline on, the re-seed below it, which no migration step reaches
 * (DATA-MIGRATE-012). It names the command for the live store only:
 * `store:restore` refuses an older backup before validation with its own
 * message (scripts/store-restore.mjs olderBackupMessage).
 */
// @spec DATA-START-005, DATA-START-014
export function olderSchemaCommand(version, baselineVersion = BASELINE_SCHEMA_VERSION) {
  return version < baselineVersion ? '`npm run seed -- --force`' : '`npm run store:migrate`';
}

/** DATA-START-005: the finding message for a store older than the code requires. */
export function olderSchemaMessage(version, baselineVersion = BASELINE_SCHEMA_VERSION) {
  return `The data store uses an older schema version than this code requires. Stop the server, then run ${olderSchemaCommand(version, baselineVersion)}.`;
}

/** DATA-START-006. */
export const NEWER_SCHEMA_MESSAGE =
  'Data was written by a newer Groundline. Start the Groundline version that wrote this store, or restore an older backup.';

/**
 * The unavailable-mode reason for blocking findings, listing the first 20.
 * @param {{ message: string }[]} blocking
 */
export function blockingFindingsMessage(blocking) {
  const schema = blocking.find((f) => f.code === 'DATA_SCHEMA_VERSION');
  if (schema) return schema.message;
  const listed = blocking.slice(0, MAX_LISTED_PROBLEMS).map((f) => String(f.message).trim());
  const more = blocking.length > MAX_LISTED_PROBLEMS ? ` ${blocking.length - MAX_LISTED_PROBLEMS} more problems are not listed.` : '';
  return `The data store failed startup validation with ${blocking.length} ${blocking.length === 1 ? 'problem' : 'problems'}. ${listed.join(' ')}${more}`;
}

// --- structural checks ------------------------------------------------------

function finding(code, message, extra = {}) {
  return { code, owner: 'DATA', message, ...extra };
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function envelopeProblems(record, info) {
  const problems = [];
  if (!Number.isInteger(record.version) || record.version < 1) problems.push('version');
  if (!isIsoInstant(record.createdAtIso)) problems.push('createdAtIso');
  if (!isIsoInstant(record.updatedAtIso)) problems.push('updatedAtIso');
  if (!(record.createdByUserId === null || typeof record.createdByUserId === 'string')) problems.push('createdByUserId');
  if (!(record.updatedByUserId === null || typeof record.updatedByUserId === 'string')) problems.push('updatedByUserId');
  if (info.softDelete) {
    const d = record.deleted;
    const valid =
      d === null ||
      (isPlainObject(d) && isIsoInstant(d.atIso) && (d.byUserId === null || typeof d.byUserId === 'string') && typeof d.reason === 'string');
    if (!Object.hasOwn(record, 'deleted') || !valid) problems.push('deleted');
  } else if (info.registered && Object.hasOwn(record, 'deleted')) {
    problems.push('deleted');
  }
  return problems;
}

function schemaVersionFinding(document) {
  const version = document.schemaVersion;
  if (!Number.isInteger(version)) {
    return finding('DATA_SCHEMA_VERSION', 'The data store has no valid schemaVersion.', { key: 'schemaVersion' });
  }
  if (version < CURRENT_SCHEMA_VERSION) return finding('DATA_SCHEMA_VERSION', olderSchemaMessage(version), { key: 'schemaVersion' });
  if (version > CURRENT_SCHEMA_VERSION) return finding('DATA_SCHEMA_VERSION', NEWER_SCHEMA_MESSAGE, { key: 'schemaVersion' });
  return null;
}

/**
 * DATA's structural findings about a store document.
 * @param {object} document
 * @param {object} registry
 * @returns {Promise<object[]>}
 */
// @spec DATA-START-005, DATA-START-006, DATA-START-007, DATA-START-009
export async function structuralFindings(document, registry) {
  if (!isPlainObject(document)) return [finding('DATA_STORE_SHAPE', 'The data store is not a JSON object.')];
  const schema = schemaVersionFinding(document);
  if (schema) return [schema];

  const findings = [];
  const catalog = collectionCatalog(registry);

  if (!Number.isInteger(document.storeRev) || document.storeRev < 0) {
    findings.push(finding('DATA_STORE_SHAPE', 'The data store storeRev is missing or not a non-negative integer.', { key: 'storeRev' }));
  }
  if (!isPlainObject(document.meta)) {
    findings.push(finding('DATA_STORE_SHAPE', 'The data store has no meta object.', { key: 'meta' }));
  }
  const epoch = document.meta?.storeEpoch;
  if (typeof epoch !== 'string' || !ULID_RE.test(epoch)) {
    findings.push(finding('DATA_STORE_SHAPE', 'The data store meta has no valid storeEpoch.', { key: 'storeEpoch' }));
  }
  const lastNumber = document.sequences?.evaluation?.lastNumber;
  if (!Number.isSafeInteger(lastNumber) || lastNumber < 0) {
    findings.push(finding('DATA_STORE_SHAPE', 'The data store has no valid evaluation sequence.', { key: 'sequences' }));
  }

  const required = new Set([...REQUIRED_COLLECTIONS, ...catalog.keys()]);
  for (const name of required) {
    if (!Array.isArray(document[name])) {
      findings.push(finding('DATA_MISSING_COLLECTION', `The data store has no ${name} collection.`, { key: name }));
    }
  }

  const idsByCollection = new Map();
  const checked = [...catalog.values()];
  if (!catalog.has('settings')) {
    checked.push({ name: 'settings', idKind: null, softDelete: false, envelope: true, registered: false, references: {} });
  }
  for (const info of checked) {
    const records = document[info.name];
    if (!Array.isArray(records)) continue;
    const seen = new Set();
    idsByCollection.set(info.name, seen);
    for (const record of records) {
      if (!isPlainObject(record)) {
        findings.push(finding('DATA_INVALID_ENVELOPE', `A ${info.name} entry is not an object.`, { collection: info.name }));
        continue;
      }
      const id = record.id;
      const label = typeof id === 'string' ? id : JSON.stringify(id ?? null);
      if (seen.has(id)) {
        findings.push(finding('DATA_DUPLICATE_ID', `The ID ${label} appears more than once in ${info.name}.`, { collection: info.name, id }));
      }
      seen.add(id);
      const formatOk = info.name === 'settings' && !info.registered ? id === 'settings' : idMatchesKind(id, info.idKind);
      if (!formatOk) {
        findings.push(finding('DATA_INVALID_ID', `The ${info.name} record ${label} has an invalid ID format.`, { collection: info.name, id: typeof id === 'string' ? id : null }));
      }
      if (info.envelope) {
        const problems = envelopeProblems(record, info);
        if (problems.length > 0) {
          findings.push(
            finding('DATA_INVALID_ENVELOPE', `The ${info.name} record ${label} has an invalid envelope (${problems.join(', ')}).`, {
              collection: info.name,
              id: typeof id === 'string' ? id : null,
              details: { fields: problems },
            }),
          );
        }
      }
    }
  }

  // Warnings: dangling references and unknown top-level keys.
  for (const info of catalog.values()) {
    const records = document[info.name];
    if (!Array.isArray(records)) continue;
    for (const [path, target] of Object.entries(info.references)) {
      const targets = idsByCollection.get(target) ?? new Set(Array.isArray(document[target]) ? document[target].map((r) => r?.id) : []);
      for (const record of records) {
        if (!isPlainObject(record)) continue;
        for (const value of valuesAtPath(record, path)) {
          if (targets.has(value)) continue;
          findings.push(
            finding('DATA_DANGLING_REFERENCE', `The ${info.name} record ${record.id} refers to ${value} in ${path}, which is not in ${target}.`, {
              collection: info.name,
              id: record.id,
              details: { path, target, value },
            }),
          );
        }
      }
    }
  }
  const known = new Set([...DOCUMENT_FIELDS, ...required]);
  for (const key of Object.keys(document)) {
    if (!known.has(key)) findings.push(finding('DATA_UNKNOWN_KEY', `The data store holds the unknown key ${key}.`, { key }));
  }
  return findings;
}

// --- the severity table -----------------------------------------------------

function stamp(found, { code, owner, severity }) {
  return { ...found, code, owner, severity };
}

function dedupeKey(f) {
  return JSON.stringify([f.code, f.message, f.collection ?? null, f.id ?? null, f.key ?? null]);
}

/** True for a finding after which no other check can say anything useful. */
function stopsValidation(f) {
  return f.code === 'DATA_SCHEMA_VERSION' || (f.code === 'DATA_STORE_SHAPE' && !f.key);
}

/**
 * Runs every check registered in the validation severity table, DATA's first.
 * @param {object} document
 * @param {object} registry
 * @param {{ mode?: 'startup' | 'strict', readSiblingFile?: (name: string) => unknown }} [options]
 * @returns {Promise<{ blocking: object[], warnings: object[] }>}
 */
// @spec DATA-START-015, DATA-START-016, DATA-START-017, DATA-START-019
export async function runValidation(document, registry, { mode = 'startup', readSiblingFile } = {}) {
  const strict = mode === 'strict';
  const blocking = [];
  const warnings = [];
  const seen = new Set();
  const add = (f) => {
    const key = dedupeKey(f);
    if (seen.has(key)) return;
    seen.add(key);
    (f.severity === 'blocking' ? blocking : warnings).push(f);
  };

  const context = {
    readSiblingFile: typeof readSiblingFile === 'function' ? (name) => readSiblingFile(name) : async () => null,
  };
  const entries = typeof registry?.validations === 'function' ? registry.validations() : [];

  async function runEntry(entry) {
    const severity = strict ? 'blocking' : entry.startupSeverity === 'warning' ? 'warning' : 'blocking';
    let found;
    try {
      found = await entry.check(document, context);
    } catch {
      found = [{ message: `The ${entry.code} check could not run on this store.` }];
    }
    const stamped = [];
    for (const f of Array.isArray(found) ? found : []) {
      if (!f || typeof f !== 'object') continue;
      const finding = stamp(f, { code: entry.code, owner: entry.owner ?? null, severity });
      add(finding);
      stamped.push(finding);
    }
    return stamped;
  }

  let stop = false;
  for (const entry of entries.filter((e) => e.owner === 'DATA')) {
    if ((await runEntry(entry)).some(stopsValidation)) stop = true;
  }
  if (stop) return { blocking, warnings };
  for (const entry of entries.filter((e) => e.owner !== 'DATA')) await runEntry(entry);
  return { blocking, warnings };
}
