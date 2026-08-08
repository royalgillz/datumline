// In-process Groundline server for the slice-10 user administration API
// tests (sub-slice 10b, areas B2 to B6): setup, reset and link tokens, the
// public password routes, own-password change, the user actions, access
// changes and user import.
//
// startUserAdminServer({ accounts, setup, clockIso, env, tokens, signIn })
// prepares the store through prepareEvalStore (eval-test-server.js: the real
// MDATA, SLA and EVAL components create the rubric library, the programs
// HAVEN and OTHER, the flags and the Care Navigators through the real API),
// sets the `users` collection to the given accounts (default every
// IAM_TEST_ACCOUNTS account: admin, qas, qaLead, opsPersonnel, opsLead,
// director, outsider, multi, the inactive `inactive` and the password-less
// `unset`), and starts a server with the data component, the real IAM
// component built from iamTestEnv(env), the real MDATA, SLA and EVAL
// components, the stub RECUR and NOTIF siblings, a manual clock at clockIso
// (default EVAL_START_ISO) and a credentials.json holding one entry per
// account plus the `tokens` given.
//
// `tokens` seeds credentials.json token entries a test cannot reach through
// the API (a setup token of a user who now has a password, a token of an
// inactive user): [{ user, token, purpose, issuedAtIso?, expiresAtIso?,
// usedAtIso?, revokedAtIso? }], `user` an account key and `token` the raw
// token text. Each entry stores only hashToken(token), the SHA-256 hash
// function IAM exports from server/iam/credential-writer.js, so the stored
// encoding is IAM's own. Each seeded user's credentialState is derived from
// the seeded file with IAM's credentialStateFor, so the store and the file
// agree at startup.
//
// The default prepared document (no `setup`, default accounts) is built
// once per test file and copied for every server.
//
// Final location: tests/helpers/server/user-admin-server.js.
// Test data only: every name, email and token below is fictional.
// @spec DATA-SEAM-001, DATA-SEAM-002, DATA-SEAM-003

import { join } from 'node:path';
import { readFile } from 'node:fs/promises';

import { createManualClock } from '../../../server/clock.js';
import { createIamComponent } from '../../../server/components/iam.js';
import { credentialStateFor, hashToken } from '../../../server/iam/credential-writer.js';

import { createStubRecur, EVAL_START_ISO, evalComponent, prepareEvalStore } from './eval-test-server.js';
import { createStubNotify } from './fixture-component.js';
import { credentialsDocument, IAM_TEST_ACCOUNTS, IAM_TEST_PASSWORD, iamTestEnv, storedUserRecord } from './iam-test-server.js';
import { mdataComponent, slaComponent } from './mdata-test-server.js';
import { testUlid } from './seeded-random.js';
import { createSessionClient, signIn } from './session-client.js';
import { readStoreFile, readStoreText } from './temp-store.js';
import { dataComponent, startTestServer, TEST_ORIGIN } from './test-server.js';

export { EVAL_START_ISO as USER_ADMIN_START_ISO };

/** The token lifetime of IAM's setup, reset and link tokens (IAM-TOKEN-005). */
export const TOKEN_LIFETIME_MS = 72 * 60 * 60 * 1000;

const TOKEN_ID_MS = Date.parse('2026-01-02T00:00:00.000Z');

let defaultDocument = null;

/** The raw token in a setup, reset or link URL (`...#/set-password?token=<token>`), or null. */
export function tokenFromLink(link) {
  const match = /#\/set-password\?token=([^&]+)$/.exec(String(link ?? ''));
  return match ? decodeURIComponent(match[1]) : null;
}

function seededTokenEntries(tokens, byKey, nowIso) {
  return tokens.map((t, index) => {
    const account = byKey[t.user];
    if (!account) throw new Error(`No test account with key ${t.user} for a seeded token.`);
    const issuedAtIso = t.issuedAtIso ?? nowIso;
    return {
      id: `TKN-${testUlid(index + 1, TOKEN_ID_MS)}`,
      tokenHash: hashToken(t.token),
      userId: account.id,
      purpose: t.purpose,
      issuedAtIso,
      issuedByUserId: IAM_TEST_ACCOUNTS.admin.id,
      expiresAtIso: t.expiresAtIso ?? new Date(Date.parse(issuedAtIso) + TOKEN_LIFETIME_MS).toISOString(),
      usedAtIso: t.usedAtIso ?? null,
      revokedAtIso: t.revokedAtIso ?? null,
    };
  });
}

/**
 * Starts the user administration server.
 * @param {{
 *   accounts?: object[],
 *   setup?: (server: object, fixture: object) => Promise<object | void>,
 *   clockIso?: string,
 *   env?: object,
 *   tokens?: { user: string, token: string, purpose: 'setup' | 'reset' | 'link', issuedAtIso?: string, expiresAtIso?: string, usedAtIso?: string | null, revokedAtIso?: string | null }[],
 *   signIn?: string[],
 * }} [opts]
 *   setup: more API calls as the Administrator on the preparing server (prepareEvalStore);
 *   env: IAM environment overrides (for example GL_PUBLIC_ORIGIN);
 *   signIn: account keys signed in at start (default ['admin']); `server.client` is the first
 */
export async function startUserAdminServer({ accounts, setup, clockIso = EVAL_START_ISO, env = {}, tokens = [], signIn: signInKeys = ['admin'] } = {}) {
  const accountList = accounts ?? Object.values(IAM_TEST_ACCOUNTS);
  let prepared;
  if (!setup && !accounts) {
    defaultDocument ??= prepareEvalStore({ accounts: accountList });
    prepared = await defaultDocument;
  } else {
    prepared = await prepareEvalStore({ accounts: accountList, setup });
  }

  const byKey = Object.fromEntries(accountList.map((a) => [a.key, a]));
  const credentials = credentialsDocument(accountList);
  credentials.tokens = seededTokenEntries(tokens, byKey, clockIso);
  const document = structuredClone(prepared.document);
  document.users = accountList.map((account) => ({ ...storedUserRecord(account), credentialState: credentialStateFor(credentials, account.id) }));

  const clock = createManualClock(clockIso);
  const notify = createStubNotify();
  const recur = createStubRecur();
  const server = await startTestServer({
    components: [dataComponent, createIamComponent({ env: iamTestEnv(env) }), mdataComponent, slaComponent, evalComponent, recur.component, notify.component],
    notify,
    clock,
    store: document,
    siblingFiles: { 'credentials.json': credentials },
  });

  const credentialsPath = join(server.dir, 'credentials.json');
  const sessions = new Map();

  async function signInAs(key, { password = IAM_TEST_PASSWORD, fresh = false } = {}) {
    if (!fresh && sessions.has(key)) return sessions.get(key);
    const account = byKey[key];
    if (!account) throw new Error(`No test account with key ${key}.`);
    const result = await signIn(server, { email: account.email, password, origin: TEST_ORIGIN });
    const session = { ...result, account };
    sessions.set(key, session);
    return session;
  }

  const handle = {
    ...server,
    close: server.close,
    fixture: prepared.fixture,
    accounts: byKey,
    accountList,
    recur,
    credentialsPath,
    /** Signs in an account (once, unless `fresh`) and returns { client, cookie, user, session, res, account }. */
    signInAs,
    /** The session client of an account (signs it in on first use). */
    async as(key) {
      return (await signInAs(key)).client;
    },
    /** A session client with no cookie, for the public routes. */
    anonymous() {
      return createSessionClient(server.url, { cookie: null, expectedUserId: null, origin: TEST_ORIGIN });
    },
    /** The parsed credentials.json as it is on disk now. */
    async readCredentials() {
      return JSON.parse(await readFile(credentialsPath, 'utf8'));
    },
    /** The raw text of credentials.json. */
    readCredentialsText() {
      return readFile(credentialsPath, 'utf8');
    },
    /** The committed store file, parsed, and its raw text. */
    readDocument() {
      return readStoreFile(server.dataPath);
    },
    readDocumentText() {
      return readStoreText(server.dataPath);
    },
    /** The committed user record, or undefined. */
    user(id) {
      return server.repo.get('users', id) ?? undefined;
    },
    /** Every audit event in the committed store, in stored order. */
    auditEvents() {
      return server.repo.list('auditEvents', {});
    },
    /** The audit events naming one entity, in stored order. */
    auditEventsFor(entityId) {
      return server.repo.list('auditEvents', {}).filter((event) => event.entityId === entityId);
    },
  };

  try {
    for (const key of signInKeys) await signInAs(key);
  } catch (error) {
    await server.close().catch(() => {});
    throw error;
  }
  if (signInKeys.length > 0) {
    handle.session = sessions.get(signInKeys[0]);
    handle.client = handle.session.client;
  }
  return handle;
}
