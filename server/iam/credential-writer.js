// IAM's credential writer (identity-access design: Credentials Store, Store
// restore, Writes Across IAM Files, User record `credentialState`,
// Interfaces > Provided "Credential writer", Starting Data; Code modules
// `server/iam/credential-writer.js`; data-platform design: Repository
// interface `tx.addParticipant`, Transaction participants, Backups
// (store:restore), Seed generator).
//
// Inside a repository transaction the writer collects the credential
// changes of that transaction and enlists the credentials file once, as the
// transaction's unit-of-work participant: the next document is computed and
// validated while the handler runs (so a bad change fails before anything
// is written), recomputed from the committed document when the participant
// writes, and reaches the file only after commit validation and before the
// data-store write (rolled back if that write fails). Every change that
// alters what `credentialState` summarizes updates the user record in the
// same transaction.
//
// Outside a transaction it records sign-in metadata (lastSignInAtIso and a
// cost-upgrade rehash), which never bumps a user record, and it computes the
// store:restore reconciliation in memory, writing it only when asked.
// @spec IAM-IFACE-006, IAM-TOKEN-003, IAM-TOKEN-004, IAM-CRED-008, IAM-CRED-009, IAM-CRED-010, IAM-CRED-011, IAM-CRED-012, IAM-CRED-013, IAM-TXN-002, IAM-TXN-003, IAM-TXN-008, IAM-USER-012, IAM-SEED-005, IAM-STORE-020, IAM-STORE-021

import { createHash, randomBytes } from 'node:crypto';
import { join } from 'node:path';

import { emptyCredentialsDocument, InvalidCredentialsDocument, validateCredentialsDocument } from './credential-store.js';

/** The sessions file beside the store, removed when every session is revoked. */
export const SESSIONS_FILE_NAME = 'sessions.json';

/** Setup, reset and link tokens are valid for 72 hours (IAM-TOKEN-005). */
export const TOKEN_LIFETIME_MS = 72 * 60 * 60 * 1000;

/**
 * The SHA-256 hash (hex) of a raw setup, reset or link token, as stored in
 * `tokens[].tokenHash`; the raw token is never stored (IAM-TOKEN-004).
 * @param {string} token
 * @returns {string}
 */
// @spec IAM-TOKEN-004, IAM-CRED-017
export function hashToken(token) {
  return createHash('sha256').update(String(token), 'utf8').digest('hex');
}

/**
 * The set-password URL of a raw token on the public origin, with the token
 * in the URL fragment: `{origin}/#/set-password?token={token}`.
 * @param {string} token
 * @param {string} publicOrigin GL_PUBLIC_ORIGIN
 * @returns {string}
 */
// @spec IAM-TOKEN-009, IAM-CONFIG-017
export function formatSetupLink(token, publicOrigin) {
  return `${String(publicOrigin ?? '').replace(/\/+$/, '')}/#/set-password?token=${encodeURIComponent(token)}`;
}

/** A user's credentials entry with no password (IAM-CRED-009, IAM-CRED-011). */
export function emptyCredentialEntry(userId) {
  return { userId, passwordHash: null, passwordSetAtIso: null, sessionEpoch: 1 };
}

/**
 * The non-secret `credentialState` summary of one user in a credentials
 * document: whether a password hash exists, the providers of the linked
 * identities, and the newest unused, unrevoked token as
 * `{ purpose, expiresAtIso }` (kept after expiry, so the Administrator sees
 * "Setup link expired").
 * @param {object} credentials the credentials document
 * @param {string} userId
 * @returns {{ hasPassword: boolean, linkedProviders: string[], pendingLink: { purpose: string, expiresAtIso: string } | null }}
 */
// @spec IAM-USER-012, IAM-CRED-006
export function credentialStateFor(credentials, userId) {
  const entry = (credentials?.credentials ?? []).find((c) => c.userId === userId);
  const linkedProviders = [];
  for (const identity of credentials?.identities ?? []) {
    if (identity.userId === userId && !linkedProviders.includes(identity.provider)) linkedProviders.push(identity.provider);
  }
  let pending = null;
  for (const token of credentials?.tokens ?? []) {
    if (token.userId !== userId || token.usedAtIso || token.revokedAtIso) continue;
    if (!pending || token.issuedAtIso > pending.issuedAtIso) pending = token;
  }
  return {
    hasPassword: typeof entry?.passwordHash === 'string' && entry.passwordHash.length > 0,
    linkedProviders,
    pendingLink: pending ? { purpose: pending.purpose, expiresAtIso: pending.expiresAtIso } : null,
  };
}

function sameCredentialState(a, b) {
  if (!a || !b) return false;
  if (Boolean(a.hasPassword) !== Boolean(b.hasPassword)) return false;
  const pa = Array.isArray(a.linkedProviders) ? a.linkedProviders : [];
  const pb = Array.isArray(b.linkedProviders) ? b.linkedProviders : [];
  if (pa.length !== pb.length || pa.some((p, i) => p !== pb[i])) return false;
  const la = a.pendingLink ?? null;
  const lb = b.pendingLink ?? null;
  if (la === null || lb === null) return la === lb;
  return la.purpose === lb.purpose && la.expiresAtIso === lb.expiresAtIso;
}

function assertValid(document) {
  const { ok, problems } = validateCredentialsDocument(document);
  if (!ok) throw new InvalidCredentialsDocument(problems);
}

function applyMutations(base, mutations) {
  let document = structuredClone(base);
  for (const mutate of mutations) {
    const returned = mutate(document);
    if (returned && typeof returned.then === 'function') {
      throw new TypeError('A credential change is a synchronous function of the draft document.');
    }
    document = returned === undefined ? document : returned;
  }
  return document;
}

function entryOf(draft, userId) {
  let entry = draft.credentials.find((c) => c.userId === userId);
  if (!entry) {
    entry = emptyCredentialEntry(userId);
    draft.credentials.push(entry);
  }
  return entry;
}

function idList(userIds) {
  const list = Array.isArray(userIds) ? userIds : [userIds];
  for (const id of list) if (typeof id !== 'string' || id.length === 0) throw new TypeError('The credential writer takes user IDs as strings.');
  return [...new Set(list)];
}

/**
 * Creates the credential writer over a loaded credential store.
 * @param {{ store: ReturnType<import('./credential-store.js').createCredentialStore> }} options
 */
// @spec IAM-IFACE-006
export function createCredentialWriter({ store } = {}) {
  if (!store || typeof store.participant !== 'function') throw new TypeError('createCredentialWriter needs the credential store.');
  const pending = new WeakMap();

  function committedOrEmpty() {
    return store.current() ?? emptyCredentialsDocument();
  }

  /**
   * Adds a credential change to transaction `tx`. `mutate(draft)` receives a
   * copy of the document as this transaction sees it and returns the next
   * one (or changes the draft and returns nothing). Returns a copy of the
   * next document; throws when it fails the credentials schema.
   * @param {object} tx a repository transaction
   * @param {(draft: object) => object | void} mutate
   */
  // @spec IAM-TXN-002, IAM-TXN-003, IAM-USER-012
  function write(tx, mutate) {
    if (!tx || typeof tx.addParticipant !== 'function') throw new TypeError('The credential writer runs inside a repository transaction.');
    if (typeof mutate !== 'function') throw new TypeError('A credential change is a function of the draft document.');
    let state = pending.get(tx);
    const before = applyMutations(committedOrEmpty(), state ? state.mutations : []);
    const mutations = state ? [...state.mutations, mutate] : [mutate];
    const next = applyMutations(committedOrEmpty(), mutations);
    assertValid(next);
    if (!state) {
      state = { mutations };
      pending.set(tx, state);
      tx.addParticipant(store.participant((current) => applyMutations(current, state.mutations)));
    } else {
      state.mutations = mutations;
    }
    syncChangedCredentialStates(tx, before, next);
    return structuredClone(next);
  }

  /**
   * Updates, in `tx`, the `credentialState` of every user whose summary
   * differs between two credentials documents, so each credentials change
   * and the user record's summary land in the same commit (IAM-USER-012).
   */
  // @spec IAM-USER-012
  function syncChangedCredentialStates(tx, before, next) {
    const userIds = new Set();
    for (const document of [before, next]) {
      for (const list of [document?.credentials, document?.identities, document?.tokens]) {
        for (const entry of list ?? []) if (typeof entry?.userId === 'string') userIds.add(entry.userId);
      }
    }
    for (const userId of userIds) {
      if (sameCredentialState(credentialStateFor(before, userId), credentialStateFor(next, userId))) continue;
      syncCredentialState(tx, userId, next);
    }
  }

  /** The credentials document as transaction `tx` sees it so far. */
  function view(tx) {
    const state = tx ? pending.get(tx) : null;
    return applyMutations(committedOrEmpty(), state ? state.mutations : []);
  }

  /**
   * Adds the empty entry `{ userId, passwordHash: null, passwordSetAtIso: null, sessionEpoch: 1 }`
   * for each new user, in the same commit as the user record. A user who
   * already has an entry keeps it. Entries are keyed only by `users` IDs:
   * no Care Navigator or other record ever receives one.
   */
  // @spec IAM-CRED-010, IAM-CRED-011, IAM-ROLE-004
  function addEmptyEntries(tx, userIds) {
    const ids = idList(userIds);
    return write(tx, (draft) => {
      for (const id of ids) if (!draft.credentials.some((c) => c.userId === id)) draft.credentials.push(emptyCredentialEntry(id));
      return draft;
    });
  }

  /**
   * Sets each user's password hash (the seed's archived hashes), with
   * passwordSetAtIso the transaction time, and sets the user record's
   * credentialState.hasPassword to true in the same transaction, with one
   * `user.updated` audit event per user (identity-access design, Starting
   * Data). The sessionEpoch is not changed here; a password set through a token
   * increments it separately (IAM-CRED-012).
   * @param {object} tx
   * @param {{ userId: string, passwordHash: string }[]} items
   */
  // @spec IAM-SEED-005, IAM-SEED-006, IAM-USER-012
  function setPasswordHashes(tx, items) {
    const list = Array.isArray(items) ? items : [];
    for (const item of list) {
      if (typeof item?.userId !== 'string' || typeof item?.passwordHash !== 'string' || item.passwordHash.length === 0) {
        throw new TypeError('setPasswordHashes takes [{ userId, passwordHash }] with a hash for every user.');
      }
      if (!tx.get('users', item.userId)) throw new TypeError(`setPasswordHashes found no user ${item.userId}.`);
    }
    const atIso = tx.now;
    const hadPassword = new Map(list.map(({ userId }) => [userId, tx.get('users', userId).credentialState?.hasPassword ?? false]));
    const next = write(tx, (draft) => {
      for (const { userId, passwordHash } of list) {
        const entry = entryOf(draft, userId);
        entry.passwordHash = passwordHash;
        entry.passwordSetAtIso = atIso;
      }
      return draft;
    });
    for (const { userId } of list) {
      const from = hadPassword.get(userId);
      const to = syncCredentialState(tx, userId, next).credentialState.hasPassword;
      const changes = from === to ? [] : [{ field: 'credentialState.hasPassword', from, to }];
      tx.appendAudit({ action: 'user.updated', entityType: 'user', entityId: userId, programCode: null, changes, details: {} });
    }
    return next;
  }

  /** Brings one user record's credentialState in line with `credentials` in `tx`. */
  // @spec IAM-USER-012
  function syncCredentialState(tx, userId, credentials = view(tx)) {
    const user = tx.get('users', userId);
    if (!user) return null;
    const derived = credentialStateFor(credentials, userId);
    if (sameCredentialState(user.credentialState, derived)) return user;
    return tx.update('users', userId, { ...structuredClone(user), credentialState: derived });
  }

  /** Adds 1 to each named user's sessionEpoch (revocation, IAM-CRED-012). */
  // @spec IAM-CRED-012
  function incrementSessionEpochs(tx, userIds) {
    const ids = idList(userIds);
    return write(tx, (draft) => {
      for (const id of ids) entryOf(draft, id).sessionEpoch += 1;
      return draft;
    });
  }

  /**
   * Issues a setup, reset or link token for a user in `tx`: 32 random bytes in
   * base64url, stored only as its SHA-256 hash with `issuedAtIso` the
   * transaction time and `expiresAtIso` 72 hours later; every earlier unused,
   * unrevoked token of the user is revoked; the user record's
   * `credentialState.pendingLink` follows in the same commit. The raw token
   * is returned to the caller only. The caller checks the issue
   * preconditions and writes the audit event.
   * @param {object} tx
   * @param {{ userId: string, purpose: 'setup' | 'reset' | 'link', issuedByUserId: string | null }} input
   * @returns {{ id: string, token: string, expiresAtIso: string }}
   */
  // @spec IAM-TOKEN-003, IAM-TOKEN-004, IAM-TOKEN-005, IAM-TOKEN-007, IAM-TOKEN-015, IAM-CRED-017
  function issueToken(tx, { userId, purpose, issuedByUserId = null } = {}) {
    if (typeof userId !== 'string' || userId.length === 0) throw new TypeError('issueToken takes the user ID as a string.');
    const atIso = tx.now;
    const expiresAtIso = new Date(Date.parse(atIso) + TOKEN_LIFETIME_MS).toISOString();
    const token = randomBytes(32).toString('base64url');
    const id = tx.allocateId('TKN');
    write(tx, (draft) => {
      for (const entry of draft.tokens) {
        if (entry.userId === userId && !entry.usedAtIso && !entry.revokedAtIso) entry.revokedAtIso = atIso;
      }
      draft.tokens.push({ id, tokenHash: hashToken(token), userId, purpose, issuedAtIso: atIso, issuedByUserId, expiresAtIso, usedAtIso: null, revokedAtIso: null });
      return draft;
    });
    return { id, token, expiresAtIso };
  }

  /**
   * Uses a token in `tx`: the user's new password hash and `passwordSetAtIso`,
   * the token's `usedAtIso` (both the transaction time) and `sessionEpoch`
   * plus 1, in one credentials write. The caller checks the use preconditions.
   * @param {object} tx
   * @param {{ tokenId: string, passwordHash: string }} input
   */
  // @spec IAM-TOKEN-006, IAM-TOKEN-023, IAM-CRED-012
  function useToken(tx, { tokenId, passwordHash } = {}) {
    if (typeof passwordHash !== 'string' || passwordHash.length === 0) throw new TypeError('useToken takes the new password hash.');
    const atIso = tx.now;
    return write(tx, (draft) => {
      const token = draft.tokens.find((t) => t.id === tokenId);
      if (!token) throw new TypeError(`useToken found no token ${tokenId}.`);
      token.usedAtIso = atIso;
      const entry = entryOf(draft, token.userId);
      entry.passwordHash = passwordHash;
      entry.passwordSetAtIso = atIso;
      entry.sessionEpoch += 1;
      return draft;
    });
  }

  /**
   * Revokes, in `tx`, every unused, unrevoked token of a user (deactivation),
   * with `revokedAtIso` the transaction time.
   * @param {object} tx
   * @param {string} userId
   */
  // @spec IAM-TOKEN-008
  function revokeUnusedTokens(tx, userId) {
    const atIso = tx.now;
    return write(tx, (draft) => {
      for (const entry of draft.tokens) {
        if (entry.userId === userId && !entry.usedAtIso && !entry.revokedAtIso) entry.revokedAtIso = atIso;
      }
      return draft;
    });
  }

  /**
   * Sets a user's new password hash in `tx` (own-password change), with
   * `passwordSetAtIso` the transaction time and `sessionEpoch` plus 1.
   * @param {object} tx
   * @param {{ userId: string, passwordHash: string }} input
   */
  // @spec IAM-PWD-013, IAM-CRED-012
  function changePassword(tx, { userId, passwordHash } = {}) {
    if (typeof passwordHash !== 'string' || passwordHash.length === 0) throw new TypeError('changePassword takes the new password hash.');
    const atIso = tx.now;
    return write(tx, (draft) => {
      const entry = entryOf(draft, userId);
      entry.passwordHash = passwordHash;
      entry.passwordSetAtIso = atIso;
      entry.sessionEpoch += 1;
      return draft;
    });
  }

  /**
   * The stored entry of a raw token, as transaction `tx` sees the document
   * (the committed document without `tx`), or null.
   * @param {string} token
   * @param {object} [tx]
   */
  function tokenEntry(token, tx = null) {
    if (typeof token !== 'string' || token.length === 0) return null;
    const hash = hashToken(token);
    return view(tx).tokens.find((t) => t.tokenHash === hash) ?? null;
  }

  /**
   * Records a sign-in outside any transaction (IAM-TXN-008): the user's one
   * signIns entry, and, when `passwordHash` is given, the cost-upgrade hash
   * of the same password. The rehash is skipped when `previousPasswordHash`
   * is given and the stored hash is no longer that value (the password was
   * changed after this sign-in verified it). Never changes sessionEpoch or
   * the user record.
   * @param {{ userId: string, provider: string, atIso: string, passwordHash?: string, previousPasswordHash?: string }} input
   */
  // @spec IAM-CRED-012, IAM-CRED-013, IAM-TXN-008, IAM-LOGIN-022
  function recordSignIn({ userId, provider, atIso, passwordHash, previousPasswordHash } = {}) {
    if (typeof userId !== 'string' || typeof provider !== 'string' || typeof atIso !== 'string') {
      return Promise.reject(new TypeError('recordSignIn takes { userId, provider, atIso }.'));
    }
    return store.update((draft) => {
      draft.signIns = draft.signIns.filter((s) => s.userId !== userId);
      draft.signIns.push({ userId, lastSignInAtIso: atIso, lastProvider: provider });
      if (typeof passwordHash === 'string' && passwordHash.length > 0) {
        const entry = draft.credentials.find((c) => c.userId === userId);
        if (entry && (previousPasswordHash === undefined || entry.passwordHash === previousPasswordHash)) entry.passwordHash = passwordHash;
      }
      return draft;
    });
  }

  /**
   * Adds empty entries outside a transaction for users found without one at
   * startup (IAM-BOOT-003). Resolves to the user IDs that received an entry.
   * @param {string[]} userIds
   */
  // @spec IAM-BOOT-003
  async function addMissingEntries(userIds) {
    const ids = idList(userIds);
    const added = [];
    await store.update((draft) => {
      for (const id of ids) {
        if (draft.credentials.some((c) => c.userId === id)) continue;
        draft.credentials.push(emptyCredentialEntry(id));
        added.push(id);
      }
      return draft;
    });
    return added;
  }

  /**
   * store:restore's reconciliation, computed in memory without writing
   * anything and without changing its inputs (IAM-STORE-020, IAM-STORE-021):
   *   - `credentials`: the kept credentials document with every entry whose
   *     userId has no user in the restored store removed, an empty entry for
   *     a restored user without one, and every remaining sessionEpoch plus 1;
   *   - `document`: the restored store document with each user's
   *     credentialState set from those credentials;
   *   - `changedUsers`: `{ userId, statusBefore, statusAfter,
   *     credentialStateBefore, credentialStateAfter }` for each restored user
   *     whose status or credential state differs from `previousDocument`.
   * @param {object} document the restored store document
   * @param {object} credentials the current credentials document
   * @param {{ previousDocument?: object | null }} [options] the store being replaced
   */
  // @spec IAM-STORE-020, IAM-STORE-021
  function reconcileForRestore(document, credentials, { previousDocument = null } = {}) {
    const restored = structuredClone(document);
    const kept = structuredClone(credentials ?? emptyCredentialsDocument());
    const users = Array.isArray(restored.users) ? restored.users : [];
    const userIds = new Set(users.map((u) => u.id));
    const known = (entry) => userIds.has(entry.userId);

    const next = {
      ...kept,
      schemaVersion: kept.schemaVersion ?? 1,
      credentials: (kept.credentials ?? []).filter(known).map((c) => ({ ...c, sessionEpoch: c.sessionEpoch + 1 })),
      identities: (kept.identities ?? []).filter(known),
      tokens: (kept.tokens ?? []).filter(known),
      signIns: (kept.signIns ?? []).filter(known),
    };
    for (const user of users) {
      if (!next.credentials.some((c) => c.userId === user.id)) next.credentials.push(emptyCredentialEntry(user.id));
    }

    const before = new Map((Array.isArray(previousDocument?.users) ? previousDocument.users : []).map((u) => [u.id, u]));
    const changedUsers = [];
    restored.users = users.map((user) => {
      const credentialState = credentialStateFor(next, user.id);
      const previous = before.get(user.id) ?? null;
      if (!previous || previous.status !== user.status || !sameCredentialState(previous.credentialState, credentialState)) {
        changedUsers.push({
          userId: user.id,
          statusBefore: previous?.status ?? null,
          statusAfter: user.status ?? null,
          credentialStateBefore: previous?.credentialState ? structuredClone(previous.credentialState) : null,
          credentialStateAfter: structuredClone(credentialState),
        });
      }
      return { ...user, credentialState };
    });

    return { document: restored, credentials: next, changedUsers };
  }

  /**
   * Writes a reconciled credentials document atomically, then removes
   * `sessions.json`, so every session is revoked (IAM-STORE-020). DATA calls
   * it only after it has written the restored store file (IAM-STORE-021).
   * @param {object} credentials
   */
  // @spec IAM-STORE-020, IAM-STORE-021
  async function writeReconciled(credentials) {
    const written = await store.write(credentials);
    try {
      await store.fs.unlink(join(store.storeDir, SESSIONS_FILE_NAME));
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
    return written;
  }

  return Object.freeze({
    write,
    view,
    addEmptyEntries,
    setPasswordHashes,
    syncCredentialState,
    incrementSessionEpochs,
    issueToken,
    useToken,
    revokeUnusedTokens,
    changePassword,
    tokenEntry,
    recordSignIn,
    addMissingEntries,
    reconcileForRestore,
    writeReconciled,
  });
}
