// The credentials file and its store (identity-access design: Credentials
// Store, Startup validation, Writes Across IAM Files; Code modules
// `server/iam/credential-store.js`; data-platform design: Module Map
// `server/repo/json-store.js` writeFileAtomic, Transaction participants,
// Backups > Backup hooks).
//
// `<storeDir>/credentials.json` holds every password hash, linked identity,
// token and sign-in fact as
// { schemaVersion: 1, credentials, identities, tokens, signIns }. The store
// keeps the committed document in memory (the server is the only writer
// while it runs), writes the file only through DATA's writeFileAtomic,
// keeps rolling backups `backups/credentials-<yyyymmddThhmmssZ>-<kind>.json`
// (startup and interval, newest 50), and joins IAM transactions as a
// unit-of-work participant whose rollback writes back the exact bytes that
// were on disk before its write. The in-memory document changes only after
// a successful file write, so it always matches the file, including after
// a failed rollback. Every write to the file is serialized inside the store.
// @spec IAM-CRED-001, IAM-CRED-002, IAM-CRED-003, IAM-CRED-004, IAM-CRED-008, IAM-CRED-014, IAM-CRED-015, IAM-TXN-002, IAM-TXN-003, IAM-TXN-004, IAM-TXN-005, DATA-STORE-009

import * as nodeFs from 'node:fs/promises';
import { join } from 'node:path';

import { isPrefixedId } from '../../src/domain/ids.js';
import { backupStamp } from '../repo/backups.js';
import { isIsoInstant } from '../repo/catalog.js';
import { DEFAULT_RENAME_RETRY_DELAYS_MS, writeFileAtomic } from '../repo/json-store.js';

/** The credentials file beside the store. */
export const CREDENTIALS_FILE_NAME = 'credentials.json';

/** The credentials file schema version. */
export const CREDENTIALS_SCHEMA_VERSION = 1;

/** Token purposes (IAM-CRED-015). */
export const TOKEN_PURPOSES = Object.freeze(['setup', 'reset', 'link']);

/** Credential backup kinds (IAM-CRED-003). */
export const CREDENTIAL_BACKUP_KINDS = Object.freeze(['startup', 'interval']);

/** How many credential backups are kept (IAM-CRED-004). */
export const CREDENTIAL_BACKUPS_KEPT = 50;

/**
 * The user ID of the first credentials entry (in the next document's order)
 * that a write adds or changes, or of the first entry it removes; null when
 * no entry differs.
 */
function firstChangedUserId(previous, next) {
  const before = new Map((previous?.credentials ?? []).map((entry) => [entry.userId, JSON.stringify(entry)]));
  for (const entry of next?.credentials ?? []) {
    if (before.get(entry.userId) !== JSON.stringify(entry)) return entry.userId;
  }
  const after = new Set((next?.credentials ?? []).map((entry) => entry.userId));
  for (const userId of before.keys()) if (!after.has(userId)) return userId;
  return null;
}

/** The invariant a failed participant rollback is recorded under (IAM-TXN-005). */
export const CREDENTIALS_INVARIANT = 'credentials_without_commit';

const BACKUP_NAME_RE = /^credentials-(\d{8}T\d{6}Z)-(startup|interval)\.json$/;

/** A new, empty credentials document. */
export function emptyCredentialsDocument() {
  return { schemaVersion: CREDENTIALS_SCHEMA_VERSION, credentials: [], identities: [], tokens: [], signIns: [] };
}

// --- schema -----------------------------------------------------------------

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

const isText = (value) => typeof value === 'string' && value.length > 0;
const isTextOrNull = (value) => value === null || typeof value === 'string';
const isIsoOrNull = (value) => value === null || isIsoInstant(value);

function checkFields(problems, label, entry, rules) {
  for (const [field, test, expected] of rules) {
    if (!Object.hasOwn(entry, field) || !test(entry[field])) problems.push(`${label} has an invalid ${field}: expected ${expected}.`);
  }
}

const CREDENTIAL_RULES = [
  ['userId', isText, 'a user ID'],
  ['passwordHash', isTextOrNull, 'a hash or null'],
  ['passwordSetAtIso', isIsoOrNull, 'an ISO instant or null'],
  ['sessionEpoch', (v) => Number.isInteger(v) && v >= 1, 'an integer of at least 1'],
];

const IDENTITY_RULES = [
  ['id', (v) => isPrefixedId(v, 'IDN'), 'IDN-<ULID>'],
  ['userId', isText, 'a user ID'],
  ['provider', isText, 'a provider ID'],
  ['issuer', isTextOrNull, 'a string or null'],
  ['tenantId', isTextOrNull, 'a string or null'],
  ['subject', isText, 'a subject'],
  ['emailAtLink', isTextOrNull, 'a string or null'],
  ['linkedAtIso', isIsoInstant, 'an ISO instant'],
  ['linkedByUserId', isTextOrNull, 'a user ID or null'],
];

const TOKEN_RULES = [
  ['id', (v) => isPrefixedId(v, 'TKN'), 'TKN-<ULID>'],
  ['tokenHash', isText, 'a token hash'],
  ['userId', isText, 'a user ID'],
  ['purpose', (v) => TOKEN_PURPOSES.includes(v), 'setup, reset or link'],
  ['issuedAtIso', isIsoInstant, 'an ISO instant'],
  ['issuedByUserId', isTextOrNull, 'a user ID or null'],
  ['expiresAtIso', isIsoInstant, 'an ISO instant'],
  ['usedAtIso', isIsoOrNull, 'an ISO instant or null'],
  ['revokedAtIso', isIsoOrNull, 'an ISO instant or null'],
];

const SIGN_IN_RULES = [
  ['userId', isText, 'a user ID'],
  ['lastSignInAtIso', isIsoInstant, 'an ISO instant'],
  ['lastProvider', isText, 'a provider ID'],
];

function checkArray(problems, document, key, rules, uniqueField) {
  const list = document[key];
  if (!Array.isArray(list)) {
    problems.push(`The ${key} array is missing.`);
    return;
  }
  const seen = new Set();
  list.forEach((entry, index) => {
    const label = `${key}[${index}]`;
    if (!isPlainObject(entry)) {
      problems.push(`${label} is not an object.`);
      return;
    }
    checkFields(problems, label, entry, rules);
    const unique = entry[uniqueField];
    if (typeof unique === 'string') {
      if (seen.has(unique)) problems.push(`${label} repeats the ${uniqueField} ${unique}.`);
      seen.add(unique);
    }
  });
}

/**
 * Checks a credentials document against the file schema. Problems are
 * PHI-free: they name array positions, fields and IDs, never a value of a
 * hash, subject or email.
 * @param {unknown} document
 * @returns {{ ok: boolean, problems: string[] }}
 */
// @spec IAM-CRED-001, IAM-CRED-008, IAM-CRED-009, IAM-CRED-014, IAM-CRED-015
export function validateCredentialsDocument(document) {
  const problems = [];
  if (!isPlainObject(document)) return { ok: false, problems: ['The credentials document is not an object.'] };
  if (document.schemaVersion !== CREDENTIALS_SCHEMA_VERSION) {
    problems.push(`The credentials document has schemaVersion ${JSON.stringify(document.schemaVersion)}; expected ${CREDENTIALS_SCHEMA_VERSION}.`);
  }
  checkArray(problems, document, 'credentials', CREDENTIAL_RULES, 'userId');
  checkArray(problems, document, 'identities', IDENTITY_RULES, 'id');
  checkArray(problems, document, 'tokens', TOKEN_RULES, 'id');
  checkArray(problems, document, 'signIns', SIGN_IN_RULES, 'userId');
  return { ok: problems.length === 0, problems };
}

/** An Error carrying the schema problems of a credentials document. */
export class InvalidCredentialsDocument extends Error {
  constructor(problems, { path = null } = {}) {
    const where = path ? ` at ${path}` : '';
    super(`The credentials document${where} fails the credentials schema: ${problems.slice(0, 5).join(' ')}`);
    this.name = 'InvalidCredentialsDocument';
    this.code = 'INVALID_CREDENTIALS_DOCUMENT';
    this.problems = [...problems];
  }
}

function assertValid(document, path) {
  const { ok, problems } = validateCredentialsDocument(document);
  if (!ok) throw new InvalidCredentialsDocument(problems, { path });
}

function serialize(document) {
  return `${JSON.stringify(document, null, 2)}\n`;
}

// --- backups ----------------------------------------------------------------

/** Parses a credential backup file name, or returns null for any other file. */
export function parseCredentialBackupName(name) {
  const match = BACKUP_NAME_RE.exec(String(name));
  return match ? { name: String(name), stamp: match[1], kind: match[2] } : null;
}

/**
 * The credential backups in `<storeDir>/backups`, oldest first.
 * @param {{ storeDir: string, fs?: object }} options
 * @returns {Promise<{ name: string, path: string, kind: string, stamp: string }[]>}
 */
export async function listCredentialBackups({ storeDir, fs = nodeFs }) {
  const dir = join(storeDir, 'backups');
  let names;
  try {
    names = await (fs ?? nodeFs).readdir(dir);
  } catch (error) {
    if (error?.code === 'ENOENT') return [];
    throw error;
  }
  return names
    .map(parseCredentialBackupName)
    .filter(Boolean)
    .sort((a, b) => (a.stamp === b.stamp ? a.name.localeCompare(b.name) : a.stamp < b.stamp ? -1 : 1))
    .map((entry) => ({ ...entry, path: join(dir, entry.name) }));
}

/**
 * The newest credential backup whose content parses as JSON, or null.
 * @param {{ storeDir: string, fs?: object }} options
 * @returns {Promise<{ name: string, path: string } | null>}
 */
// @spec IAM-BOOT-001, IAM-BOOT-002, IAM-CRED-003
export async function newestParsableCredentialBackup({ storeDir, fs = nodeFs }) {
  const adapter = fs ?? nodeFs;
  const backups = await listCredentialBackups({ storeDir, fs: adapter });
  for (let i = backups.length - 1; i >= 0; i -= 1) {
    try {
      JSON.parse(await adapter.readFile(backups[i].path, 'utf8'));
      return { name: backups[i].name, path: backups[i].path, kind: backups[i].kind };
    } catch {
      // Unreadable or not JSON: try the next older backup.
    }
  }
  return null;
}

// --- the store --------------------------------------------------------------

/**
 * Creates the credential store for `<storeDir>/credentials.json`.
 * @param {{ storeDir: string, fs?: object, clock: { nowIso: () => string }, renameRetryDelaysMs?: number[] }} options
 */
// @spec IAM-CRED-001, IAM-CRED-002, IAM-CRED-003, IAM-CRED-004, IAM-TXN-003, IAM-TXN-004, IAM-TXN-005
export function createCredentialStore({ storeDir, fs = nodeFs, clock, renameRetryDelaysMs = DEFAULT_RENAME_RETRY_DELAYS_MS } = {}) {
  if (typeof storeDir !== 'string' || storeDir.length === 0) throw new TypeError('createCredentialStore needs the store directory.');
  const adapter = fs ?? nodeFs;
  const path = join(storeDir, CREDENTIALS_FILE_NAME);
  const backupsDir = join(storeDir, 'backups');

  let committed = null; // the in-memory document, matching the file
  let committedText = null; // the exact bytes of the file
  let lastBackupText = null; // the bytes of the last backup this store wrote
  let queue = Promise.resolve();

  /** Runs `work` after every earlier file operation of this store. */
  function serialized(work) {
    const run = queue.then(work, work);
    queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async function writeText(text) {
    await writeFileAtomic(path, text, { fs: adapter, renameRetryDelaysMs });
  }

  /** Writes a validated document; the memory follows only a successful write. */
  async function writeDocument(document) {
    const text = serialize(document);
    await writeText(text);
    committed = structuredClone(document);
    committedText = text;
    return structuredClone(document);
  }

  /**
   * Reads and checks the file. Resolves to the document (kept in memory), to
   * null when the file does not exist; rejects when it does not parse or
   * fails the schema.
   */
  async function load() {
    let text;
    try {
      text = await adapter.readFile(path, 'utf8');
    } catch (error) {
      if (error?.code === 'ENOENT') {
        committed = null;
        committedText = null;
        return null;
      }
      throw error;
    }
    const document = JSON.parse(text);
    assertValid(document, path);
    committed = document;
    committedText = text;
    return structuredClone(document);
  }

  /** A copy of the in-memory document, or null before a file exists. */
  function current() {
    return committed === null ? null : structuredClone(committed);
  }

  /** Validates and writes a whole document atomically. */
  async function write(document) {
    assertValid(document, path);
    const next = structuredClone(document);
    return serialized(() => writeDocument(next));
  }

  /**
   * Applies `mutate(draft)` to a copy of the current document at write time
   * and writes the result when it differs. `mutate` returns the next
   * document (or changes the draft and returns nothing). Resolves to
   * `{ changed, document }`. Used for writes outside a repository
   * transaction: sign-in metadata (IAM-TXN-008) and token pruning.
   */
  function update(mutate) {
    return serialized(async () => {
      const base = committed === null ? emptyCredentialsDocument() : structuredClone(committed);
      const draft = structuredClone(base);
      const returned = await mutate(draft);
      const next = returned === undefined ? draft : returned;
      assertValid(next, path);
      if (JSON.stringify(next) === JSON.stringify(base)) return { changed: false, document: current() };
      return { changed: true, document: await writeDocument(next) };
    });
  }

  /**
   * Copies the committed file to `backups/credentials-<stamp>-<kind>.json`
   * and prunes the credential backups to the newest 50.
   * @param {'startup' | 'interval'} kind
   * @param {{ nowIso?: string }} [options] the backup instant (default: the clock)
   */
  // @spec IAM-CRED-003, IAM-CRED-004
  function writeBackup(kind, { nowIso } = {}) {
    if (!CREDENTIAL_BACKUP_KINDS.includes(kind)) return Promise.reject(new TypeError(`Unknown credential backup kind ${JSON.stringify(kind)}.`));
    return serialized(async () => {
      const at = nowIso ?? clock?.nowIso?.();
      if (typeof at !== 'string') throw new TypeError('A credential backup needs the current time.');
      const name = `credentials-${backupStamp(at)}-${kind}.json`;
      const target = join(backupsDir, name);
      await adapter.mkdir(backupsDir, { recursive: true });
      const text = committedText ?? (await adapter.readFile(path, 'utf8'));
      await writeFileAtomic(target, text, { fs: adapter, renameRetryDelaysMs });
      lastBackupText = text;
      await pruneBackups();
      return { name, path: target, kind };
    });
  }

  async function pruneBackups() {
    const backups = await listCredentialBackups({ storeDir, fs: adapter });
    const excess = backups.slice(0, Math.max(0, backups.length - CREDENTIAL_BACKUPS_KEPT));
    for (const backup of excess) {
      try {
        await adapter.unlink(backup.path);
      } catch (error) {
        if (error?.code !== 'ENOENT') throw error;
      }
    }
    return excess.map((b) => b.name);
  }

  /**
   * The backup hook for DATA's `store.backup` job (`platform.backupHook`):
   * writes an interval backup when the file changed since the last backup
   * this store wrote, and nothing when there is no file.
   */
  // @spec IAM-CRED-003
  async function backupHook({ kind = 'interval', nowIso } = {}) {
    if (committedText === null || committedText === lastBackupText) return null;
    return writeBackup(CREDENTIAL_BACKUP_KINDS.includes(kind) ? kind : 'interval', { nowIso });
  }

  /**
   * The unit-of-work participant for one transaction. `next` is the next
   * document, or a function returning it from the current one, evaluated at
   * validate and again at write time (so a metadata write that landed in
   * between is kept).
   * @param {object | ((current: object) => object)} next
   */
  // @spec IAM-TXN-002, IAM-TXN-003, IAM-TXN-004, IAM-TXN-005
  function participant(next) {
    const resolve = () => {
      const document = typeof next === 'function' ? next(current() ?? emptyCredentialsDocument()) : next;
      return structuredClone(document);
    };
    let wrote = false;
    let previousText = null;
    let previousDocument = null;
    // The user whose credentials entry this transaction's write changed, so a
    // failed rollback names the user ID (IAM-TXN-005).
    let changedUserId = null;

    return Object.freeze({
      invariant: CREDENTIALS_INVARIANT,
      collection: 'users',
      get id() {
        return changedUserId;
      },
      async validate() {
        assertValid(resolve(), path);
      },
      write() {
        return serialized(async () => {
          const document = resolve();
          assertValid(document, path);
          previousText = committedText;
          previousDocument = committed === null ? null : structuredClone(committed);
          changedUserId = firstChangedUserId(previousDocument, document);
          await writeDocument(document);
          wrote = true;
        });
      },
      rollback() {
        return serialized(async () => {
          if (!wrote) return;
          if (previousText === null) {
            // There was no file before this transaction: remove the one it wrote.
            try {
              await adapter.unlink(path);
            } catch (error) {
              if (error?.code !== 'ENOENT') throw error;
            }
          } else {
            await writeText(previousText);
          }
          committed = previousDocument;
          committedText = previousText;
          wrote = false;
        });
      },
    });
  }

  return Object.freeze({
    path,
    storeDir,
    fs: adapter,
    clock,
    load,
    current,
    write,
    update,
    writeBackup,
    backupHook,
    participant,
  });
}
