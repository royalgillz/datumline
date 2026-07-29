// IAM's credential checks in DATA's validation severity table and the
// usable-Administrator rule (identity-access design: Credentials Store >
// Startup validation, User Records and Lifecycle > Self-protection and the
// last Administrator; Code modules `server/iam/validation.js`; data-platform
// design: Component registration `platform.validation`, Validation
// severity, Module contracts > Validation findings).
//
// The checks read credentials.json only through
// context.readSiblingFile("credentials.json") (null when the file is
// missing; a rejection when it does not parse), so the seed's final
// validation and store:restore check the credentials they are about to
// write. A missing file while the store holds users and a file that does not
// parse or fails the schema are `blocking`; a user without a credentials
// entry and an orphan credentials, identity or token entry are `warning`.
// In strict mode DATA's runValidation treats every finding as blocking.
// Findings name users by ID only (PHI-free).
// @spec IAM-BOOT-001, IAM-BOOT-002, IAM-BOOT-003, IAM-BOOT-004, IAM-BOOT-006, IAM-GUARD-001, IAM-GUARD-002

import * as nodeFs from 'node:fs/promises';
import { join } from 'node:path';

import { CREDENTIALS_FILE_NAME, newestParsableCredentialBackup, validateCredentialsDocument } from './credential-store.js';

/** IAM's validation codes and their startup severities. */
export const IAM_VALIDATION_CODES = Object.freeze({
  file: 'IAM_CREDENTIALS_FILE',
  missingEntries: 'IAM_CREDENTIALS_MISSING_ENTRY',
  orphans: 'IAM_CREDENTIALS_ORPHAN',
});

const MAX_LISTED_IDS = 20;

/**
 * IAM-GUARD-001, IAM-GUARD-002: role `administrator`, status `active`, and a
 * password hash while `local` is enabled or a linked identity for an enabled
 * provider. A pending setup token does not count.
 * @param {object} user a stored users record
 * @param {object} credentials the credentials document
 * @param {{ enabledProviders?: string[] }} [options]
 * @returns {boolean}
 */
// @spec IAM-GUARD-001, IAM-GUARD-002
export function isUsableAdministrator(user, credentials, { enabledProviders = [] } = {}) {
  if (!user || user.role !== 'administrator' || user.status !== 'active') return false;
  const enabled = new Set(Array.isArray(enabledProviders) ? enabledProviders : []);
  const entry = (credentials?.credentials ?? []).find((c) => c?.userId === user.id);
  if (enabled.has('local') && typeof entry?.passwordHash === 'string' && entry.passwordHash.length > 0) return true;
  return (credentials?.identities ?? []).some((identity) => identity?.userId === user.id && enabled.has(identity.provider));
}

/**
 * True when at least one user is a usable Administrator.
 * @param {object[]} users
 * @param {object} credentials
 * @param {{ enabledProviders?: string[] }} [options]
 */
// @spec IAM-GUARD-001, IAM-BOOT-005
export function hasUsableAdministrator(users, credentials, options) {
  return (Array.isArray(users) ? users : []).some((user) => isUsableAdministrator(user, credentials, options));
}

/** IAM-BOOT-001: the operator message for a missing credentials file. */
export function missingCredentialsMessage(path, backup) {
  const name = typeof backup === 'string' ? backup : (backup?.name ?? null);
  if (!name) {
    return `No credential file at ${path}. No credential backup was found. Stop the server, then run \`npm run iam:admin\` to create a new credential file.`;
  }
  return `No credential file at ${path}. Stop the server, then copy the newest credential backup (${name}) into place, or run \`npm run iam:admin\` to create a new credential file.`;
}

/** IAM-BOOT-002: the operator message for a credentials file that does not parse or fails the schema. */
export function invalidCredentialsMessage(path, backup, { reason = 'parse' } = {}) {
  const name = typeof backup === 'string' ? backup : (backup?.name ?? null);
  const what = reason === 'schema' ? 'fails the credentials schema' : 'is not valid JSON';
  if (!name) {
    return `The credential file ${path} ${what}, and no credential backup parses. Stop the server, then run \`npm run iam:admin\` to create a new credential file.`;
  }
  return `The credential file ${path} ${what}. The newest credential backup that parses is ${name}. Stop the server, then copy it into place as ${CREDENTIALS_FILE_NAME}, or run \`npm run iam:admin\` to create a new credential file.`;
}

function listIds(ids) {
  const shown = ids.slice(0, MAX_LISTED_IDS).join(', ');
  return ids.length > MAX_LISTED_IDS ? `${shown} and ${ids.length - MAX_LISTED_IDS} more` : shown;
}

/**
 * Reads and classifies the credentials file once per validation run.
 * @returns {Promise<{ state: 'missing' | 'unparsable' | 'invalid' | 'ok', document?: object, problems?: string[] }>}
 */
async function readCredentials(context) {
  if (typeof context?.readSiblingFile !== 'function') return { state: 'missing' };
  let content;
  try {
    content = await context.readSiblingFile(CREDENTIALS_FILE_NAME);
  } catch {
    return { state: 'unparsable' };
  }
  if (content === null || content === undefined) return { state: 'missing' };
  if (typeof content === 'string') {
    try {
      content = JSON.parse(content);
    } catch {
      return { state: 'unparsable' };
    }
  }
  const { ok, problems } = validateCredentialsDocument(content);
  return ok ? { state: 'ok', document: content } : { state: 'invalid', problems, document: content };
}

/**
 * IAM's checks for the validation severity table, each
 * `{ code, owner: 'IAM', startupSeverity, check(document, context) }`.
 * `storeDir` locates credentials.json and its backups for the messages.
 * @param {{ storeDir: string, fs?: object }} options
 */
// @spec IAM-BOOT-001, IAM-BOOT-002, IAM-BOOT-003, IAM-BOOT-004, IAM-BOOT-006
export function iamValidationChecks({ storeDir, fs = nodeFs } = {}) {
  const adapter = fs ?? nodeFs;
  const path = storeDir ? join(storeDir, CREDENTIALS_FILE_NAME) : CREDENTIALS_FILE_NAME;
  const reads = new WeakMap();

  function credentialsFor(context) {
    const key = context && typeof context === 'object' ? context : null;
    if (!key) return readCredentials(context);
    if (!reads.has(key)) reads.set(key, readCredentials(context));
    return reads.get(key);
  }

  async function newestBackup() {
    if (!storeDir) return null;
    try {
      return await newestParsableCredentialBackup({ storeDir, fs: adapter });
    } catch {
      return null;
    }
  }

  const usersOf = (document) => (Array.isArray(document?.users) ? document.users.filter((u) => u && typeof u.id === 'string') : []);

  // @spec IAM-BOOT-001, IAM-BOOT-002
  async function checkFile(document, context) {
    const read = await credentialsFor(context);
    if (read.state === 'missing') {
      if (usersOf(document).length === 0) return [];
      return [{ message: missingCredentialsMessage(path, await newestBackup()), details: { file: CREDENTIALS_FILE_NAME, state: 'missing' } }];
    }
    if (read.state === 'unparsable' || read.state === 'invalid') {
      const reason = read.state === 'invalid' ? 'schema' : 'parse';
      return [
        {
          message: invalidCredentialsMessage(path, await newestBackup(), { reason }),
          details: { file: CREDENTIALS_FILE_NAME, state: read.state, problems: (read.problems ?? []).slice(0, MAX_LISTED_IDS) },
        },
      ];
    }
    return [];
  }

  // @spec IAM-BOOT-003
  async function checkMissingEntries(document, context) {
    const read = await credentialsFor(context);
    if (read.state !== 'ok') return [];
    const withEntry = new Set(read.document.credentials.map((c) => c.userId));
    const missing = usersOf(document).map((u) => u.id).filter((id) => !withEntry.has(id));
    if (missing.length === 0) return [];
    return [
      {
        message: `${missing.length} user(s) have no credentials entry: ${listIds(missing)}. An entry with no password is added at startup; it grants nothing.`,
        details: { userIds: missing },
      },
    ];
  }

  // @spec IAM-BOOT-004
  async function checkOrphans(document, context) {
    const read = await credentialsFor(context);
    if (read.state !== 'ok') return [];
    const userIds = new Set(usersOf(document).map((u) => u.id));
    const orphans = { credentials: [], identities: [], tokens: [] };
    for (const key of Object.keys(orphans)) {
      for (const entry of read.document[key]) if (!userIds.has(entry.userId) && !orphans[key].includes(entry.userId)) orphans[key].push(entry.userId);
    }
    const all = [...new Set([...orphans.credentials, ...orphans.identities, ...orphans.tokens])];
    if (all.length === 0) return [];
    return [
      {
        message: `The credential file holds entries for ${all.length} user ID(s) with no user record: ${listIds(all)}. They are kept; a store restore removes them.`,
        details: { userIds: all, credentials: orphans.credentials, identities: orphans.identities, tokens: orphans.tokens },
      },
    ];
  }

  return Object.freeze([
    Object.freeze({ code: IAM_VALIDATION_CODES.file, owner: 'IAM', startupSeverity: 'blocking', check: checkFile }),
    Object.freeze({ code: IAM_VALIDATION_CODES.missingEntries, owner: 'IAM', startupSeverity: 'warning', check: checkMissingEntries }),
    Object.freeze({ code: IAM_VALIDATION_CODES.orphans, owner: 'IAM', startupSeverity: 'warning', check: checkOrphans }),
  ]);
}

/**
 * Registers IAM's checks through `platform.validation`, locating the
 * credentials file in `platform.config.storeDir` unless `storeDir` is given.
 * @param {object} platform a component's platform object
 * @param {{ storeDir?: string, fs?: object }} [options]
 */
// @spec IAM-BOOT-006
export function registerIamValidations(platform, { storeDir, fs } = {}) {
  const dir = storeDir ?? platform?.config?.storeDir;
  for (const spec of iamValidationChecks({ storeDir: dir, fs: fs ?? platform?.fs })) platform.validation({ ...spec });
}
