// The `iam` component: Identity and Access's part of the assembly,
// contributed through register(platform) like every other component
// (identity-access design: Code modules, Interfaces; data-platform design:
// Module Map, Component registration).
//
// createIamComponent({ env, fs }) returns the `{ key: 'iam', register }` entry
// for a given environment object and fs/promises-compatible adapter (the test
// seam for IAM's settings and files); `register(platform)` is the production
// entry, reading IAM's settings from `process.env`.
//
// register(platform):
//   - reads IAM's settings with loadIamConfig(env), which refuses a missing or
//     short GL_SESSION_SECRET, so createServer rejects naming
//     `npm run iam:init-env`;
//   - registers the `users` collection with its standard reads, the USR, IDN
//     and TKN prefixes, IAM's error codes, the user creates, actions and
//     queries (server/routes/users.js: create, update, deactivate,
//     reactivate, revokeSessions, issueSetupLink, issueSetupLinks,
//     accessChangePreview and the users import kind) with their permission
//     declarations, the link endpoints ahead of DATA's action routes, the
//     auth routes (public as the design lists them), the hourly `iam.prune` job, the credential checks of the
//     validation severity table, the iam.sessions, iam.signInAudit and
//     iam.administrators health conditions and the credential backup hook;
//   - provides iam.sessionMiddleware, iam.buildActor, iam.canSee (bound to
//     the repository's committed snapshot for the rules that read other
//     records),
//     iam.canPerform, iam.project, iam.scopeFilter, iam.userById,
//     iam.activeUsersWithRole, iam.directory, iam.declarePermissions and
//     iam.credentialWriter.
//
// IAM's files live beside the store. When the platform builds IAM's routes it
// hands over the store directory, the clock, the logger, the repository and
// the live hub (`services`); the component then builds the credential store,
// the session store, the credential writer, the identity providers, the
// sign-in limiter and the session middleware, and starts loading
// credentials.json and sessions.json before the server listens. Every IAM
// route and the session middleware wait for that load. At load it writes the
// `startup` credential backup, adds an empty credentials entry for a user
// found without one (IAM-BOOT-003) and logs an error when no usable
// Administrator exists (IAM-BOOT-005). It also subscribes to the
// repository's commits: when a deactivation or a sign out everywhere has
// committed, the user service's revocation for that request revokes the
// user's sessions through the session middleware's revokeUserSessions
// (Writes Across IAM Files, step 5).
//
// `iam.credentialWriter` is the writer's generic call `(tx, mutate)`:
// `mutate(draft)` receives a copy of the current credentials document and
// returns the next one, and the file joins `tx` as its participant.
//
// Offline start (the seed generator, data-platform design Seed generator
// steps 2 and 5): `iam.startOffline({ repo, clock, logger })` builds IAM's
// parts with no route and no file. The credential store keeps the
// credentials document in memory, starting empty (an existing
// credentials.json beside the output is never read), so the user create
// handler's empty entries and the seed's `setPasswordHashes` transaction
// work as they do on a server, and nothing reaches disk. It resolves to
// `{ credentialWriter, credentials() }`: the writer for the seed's
// credential transaction and the document the generator validates and then
// writes once through the writer's `writeReconciled`. The session store is
// an empty stand-in, since the seed signs no one in.
// Test data only: this module holds no record, no secret and no PHI.
// @spec IAM-IFACE-001, IAM-IFACE-002, IAM-IFACE-004, IAM-IFACE-005, IAM-IFACE-006, IAM-IFACE-007, IAM-IFACE-009, IAM-ACTOR-001, IAM-CRED-007, IAM-BOOT-003, IAM-BOOT-005, IAM-BOOT-006, IAM-BOOT-007, IAM-CRED-003, IAM-PIPE-002

import * as nodeFs from 'node:fs/promises';
import { dirname } from 'node:path';

import { buildActor } from '../iam/actor.js';
import { loadIamConfig } from '../iam/config.js';
import { createCredentialStore, CREDENTIALS_FILE_NAME, emptyCredentialsDocument, validateCredentialsDocument } from '../iam/credential-store.js';
import { createCredentialWriter, formatSetupLink } from '../iam/credential-writer.js';
import { activeUsersWithRole, directory, userById } from '../iam/directory.js';
import { createAdministratorsCondition, createSignInAuditCondition, registerIamHealthConditions } from '../iam/health.js';
import { canPerform, declarePermissions } from '../iam/permissions.js';
import { project } from '../iam/projection.js';
import { createProviders } from '../iam/providers.js';
import { createPruneJob } from '../iam/prune.js';
import { createSignInLimiter } from '../iam/rate-limiter.js';
import { createSessionMiddleware } from '../iam/session-middleware.js';
import { createSessionStore } from '../iam/session-store.js';
import { registerIamValidations } from '../iam/validation.js';
import { canSee, derivedCareNavigatorRefs, scopeFilter } from '../iam/visibility.js';
import { publicAuthRoutes, sessionAuthRoutes } from '../routes/auth.js';
import { registerUserRoutes, userLinkRoutes } from '../routes/users.js';
import { createUserImportHandlers } from '../services/user-import.js';
import { createUserService } from '../services/users.js';

/** IAM's error codes (identity-access design, Error Codes and Audit Action Codes). */
export const IAM_ERROR_CODES = Object.freeze(
  [
    ['INVALID_CREDENTIALS', 401],
    ['ACCOUNT_INACTIVE', 403],
    ['NO_PROFILE', 403],
    ['SESSION_USER_CHANGED', 409],
    ['LAST_ADMINISTRATOR', 409],
    ['INVALID_TOKEN', 422],
    ['SELF_CHANGE_NOT_ALLOWED', 422],
    ['ACCESS_CHANGE_NOT_CONFIRMED', 422],
  ].map(([code, status]) => Object.freeze({ code, status })),
);

/** IAM's ID prefixes (IAM-CRED-007; `USR` for the users collection). */
export const IAM_PREFIXES = Object.freeze([
  Object.freeze({ prefix: 'USR', record: 'User' }),
  Object.freeze({ prefix: 'IDN', record: 'Linked external identity (credentials file)' }),
  Object.freeze({ prefix: 'TKN', record: 'Setup, reset or link token (credentials file)' }),
]);

/**
 * An fs/promises-shaped adapter over a map of path to text, enough for the
 * credential store's atomic write (open, write, sync, close, rename) and
 * reads: the offline credential document never touches disk.
 */
function memoryFiles() {
  const files = new Map();
  const missing = (path) => Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });
  return {
    async open(path) {
      let text = '';
      return { writeFile: async (value) => void (text = String(value)), sync: async () => {}, close: async () => void files.set(path, text) };
    },
    async rename(from, to) {
      if (!files.has(from)) throw missing(from);
      files.set(to, files.get(from));
      files.delete(from);
    },
    async unlink(path) {
      if (!files.delete(path)) throw missing(path);
    },
    async readFile(path) {
      if (!files.has(path)) throw missing(path);
      return files.get(path);
    },
    async mkdir() {},
  };
}

function notStarted(what) {
  return new Error(`IAM's ${what} is not ready: the server has not built IAM's routes yet.`);
}

/** Whether a session record is still live at `nowMs` (absolute and, when enabled, idle deadline). */
function isLiveSession(record, nowMs, idleTimeoutMs) {
  if (!record) return false;
  if (nowMs > Date.parse(record.absoluteExpiresAtIso)) return false;
  if (idleTimeoutMs !== null && nowMs > Date.parse(record.lastActivityAtIso) + idleTimeoutMs) return false;
  return true;
}

/**
 * Builds the `iam` component for an environment object and file adapter.
 * @param {{ env?: Record<string, string | undefined>, fs?: object }} [options]
 * @returns {{ key: 'iam', register: (platform: object) => void }}
 */
// @spec IAM-IFACE-001, IAM-IFACE-002, IAM-IFACE-004, IAM-IFACE-005, IAM-IFACE-006, IAM-IFACE-007, IAM-IFACE-009, IAM-IFACE-010, IAM-ACTOR-001, IAM-CRED-007, IAM-BOOT-006, IAM-BOOT-007
export function createIamComponent({ env = {}, fs } = {}) {
  const iamFs = fs ?? nodeFs;

  function register(platform) {
    const config = loadIamConfig(env ?? {});
    const idleTimeoutMs = Number.isFinite(config.idleTimeoutMinutes) && config.idleTimeoutMinutes > 0 ? config.idleTimeoutMinutes * 60 * 1000 : null;

    /** The parts built once the platform hands over its route services. */
    let started = null;

    const signInAudit = createSignInAuditCondition();
    const administrators = createAdministratorsCondition({
      listUsers: () => (started ? started.repo.list('users', {}) : []),
      currentCredentials: () => {
        if (!started) return null;
        return started.credentialsLoaded ? started.credentialStore.current() : started.startupCredentials;
      },
      enabledProviders: () => (started ? started.providers.list().map((p) => p.id) : []),
    });

    // --- registrations ----------------------------------------------------------------------

    for (const { prefix, record } of IAM_PREFIXES) platform.prefix(prefix, { owner: 'IAM', record });
    platform.errorCodes('IAM', IAM_ERROR_CODES.map((entry) => ({ ...entry })));

    // The handlers run inside a request, after IAM's load; each waits for it
    // (`ready`) before its first credential call, which is then synchronous.
    const writer = () => {
      if (!started) throw notStarted('credential writer');
      return started.credentialWriter;
    };
    const userService = createUserService({
      credentialWriter: {
        addEmptyEntries: async (tx, userIds) => {
          if (!started) throw notStarted('credential writer');
          await started.ready;
          return started.credentialWriter.addEmptyEntries(tx, userIds);
        },
        view: (tx) => writer().view(tx),
        incrementSessionEpochs: (tx, userIds) => writer().incrementSessionEpochs(tx, userIds),
        revokeUnusedTokens: (tx, userId) => writer().revokeUnusedTokens(tx, userId),
        issueToken: (tx, input) => writer().issueToken(tx, input),
      },
      ready: async () => {
        if (!started) throw notStarted('credential writer');
        await started.ready;
      },
      programByCode: platform.use('mdata.programByCode'),
      formatLink: (token) => formatSetupLink(token, config.publicOrigin),
      enabledProviders: () => (started?.providers ? started.providers.list().map((p) => p.id) : ['local']),
      redirectProviderEnabled: () => Boolean(started?.providers?.list().some((p) => p.kind === 'redirect')),
    });
    const userImport = createUserImportHandlers({ provided: (name) => platform.provided?.(name) ?? null });
    registerUserRoutes(platform, { ...userService, ...userImport });

    // The credential checks read credentials.json through
    // context.readSiblingFile during startup validation, before the server
    // listens; the document they read is kept so the iam.administrators
    // condition and the startup error log can judge Administrator access from
    // the first request on, while IAM's own load is still running.
    let startupCredentials = null;
    const sharedContexts = new WeakMap();
    function observedContext(context) {
      if (!context || typeof context !== 'object' || typeof context.readSiblingFile !== 'function') return context;
      if (!sharedContexts.has(context)) {
        sharedContexts.set(context, {
          ...context,
          readSiblingFile: async (name) => {
            const content = await context.readSiblingFile(name);
            if (name === CREDENTIALS_FILE_NAME && validateCredentialsDocument(content).ok) startupCredentials = content;
            return content;
          },
        });
      }
      return sharedContexts.get(context);
    }
    const validationPlatform = Object.create(platform, {
      validation: { value: (spec) => platform.validation({ ...spec, check: (document, context) => spec.check(document, observedContext(context)) }) },
    });
    registerIamValidations(validationPlatform, { storeDir: platform.config?.storeDir, fs: iamFs });

    registerIamHealthConditions(platform, {
      sessionStore: () => started?.sessionStore ?? null,
      signInAudit,
      // Before IAM's files are loaded there is nothing to judge yet.
      administrators: {
        read: () =>
          started && (started.credentialsLoaded || started.startupCredentials)
            ? administrators.read()
            : { degraded: false, message: 'Administrator access is checked once the credential file is loaded.', details: { noUsableAdministrator: false } },
      },
    });

    const pruneJob = createPruneJob({
      sessionStore: () => started?.sessionStore ?? null,
      credentialStore: () => started?.credentialStore ?? null,
      credentialWriter: () => started?.credentialWriter ?? null,
      idleTimeoutMinutes: config.idleTimeoutMinutes,
    });
    platform.job({
      ...pruneJob,
      // A run waits for IAM's files; before the routes are built there is nothing to prune.
      run: async (ctx) => {
        if (!started) return;
        await started.ready;
        await pruneJob.run(ctx);
      },
    });

    if (typeof platform.backupHook === 'function') {
      platform.backupHook((run) => (started?.loaded ? started.credentialStore.backupHook(run) : null));
    }

    // --- provided functions -----------------------------------------------------------------

    function credentialFor(userId) {
      const document = started?.credentialStore.current() ?? null;
      return document?.credentials.find((entry) => entry.userId === userId) ?? null;
    }

    /** The sign-in data the Administrator's full user projection reads (IAM-USER-014). */
    const projectionSources = Object.freeze({
      lastSignInAtIso: (userId) => {
        const document = started?.credentialStore.current() ?? null;
        return document?.signIns.find((entry) => entry.userId === userId)?.lastSignInAtIso ?? null;
      },
      activeSessionCount: (userId) => {
        if (!started) return 0;
        const nowMs = started.clock.nowMs();
        return started.sessionStore.sessionsOfUser(userId).filter((record) => isLiveSession(record, nowMs, idleTimeoutMs)).length;
      },
      nowIso: () => (started ? started.clock.nowIso() : null),
      linkedIdentities: (userId) => {
        const document = started?.credentialStore.current() ?? null;
        return (document?.identities ?? []).filter((identity) => identity.userId === userId).map(({ provider, emailAtLink }) => ({ provider, emailAtLink }));
      },
    });

    /**
     * The provided `canSee(actor, collection, record)`: the visibility table,
     * with the rules that read other records (Care Navigators named on an
     * evaluation or recurrence case, an audit event's entity) reading them
     * from the repository's committed snapshot, so every caller of the
     * three-argument function gets the whole table.
     */
    // @spec IAM-VIS-001, IAM-VIS-008, IAM-VIS-009, IAM-VIS-030
    function canSeeWithStore(actor, collection, record, view) {
      return canSee(actor, collection, record, view ?? started?.repo ?? undefined);
    }

    // @spec IAM-IFACE-004, IAM-USER-014
    function projectForReader(collection, record, actor, context = {}) {
      return project(collection, record, actor, { ...projectionSources, ...(context ?? {}) });
    }

    // @spec IAM-PIPE-001, IAM-PIPE-003
    function sessionMiddleware(req, res, next) {
      if (!started) {
        next(notStarted('session middleware'));
        return;
      }
      started.ready.then(() => started.sessions.middleware(req, res, next), next);
    }

    // The writer works on the loaded credentials document, so a call waits for IAM's load.
    async function credentialWriterCall(tx, mutate) {
      if (!started) throw notStarted('credential writer');
      await started.ready;
      return started.credentialWriter.write(tx, mutate);
    }

    platform.provide('iam.sessionMiddleware', sessionMiddleware);
    platform.provide('iam.buildActor', buildActor);
    platform.provide('iam.canSee', canSeeWithStore);
    platform.provide('iam.canPerform', canPerform);
    platform.provide('iam.project', projectForReader);
    platform.provide('iam.scopeFilter', scopeFilter);
    platform.provide('iam.userById', userById);
    platform.provide('iam.activeUsersWithRole', activeUsersWithRole);
    platform.provide('iam.directory', directory);
    platform.provide('iam.declarePermissions', declarePermissions);
    platform.provide('iam.credentialWriter', credentialWriterCall);

    // --- start: IAM's files and session parts, from the route services -------------------------

    /**
     * Builds IAM's stateful parts from the route services, once, and starts
     * loading credentials.json and sessions.json.
     */
    // @spec IAM-BOOT-003, IAM-BOOT-005, IAM-CRED-003, IAM-STORE-003, IAM-STORE-011
    function start(services) {
      if (started) return started;
      const { repo, clock, logger = null, live = null } = services;
      const serverConfig = services.config ?? {};
      const storeDir = serverConfig.storeDir ?? (serverConfig.dataPath ? dirname(serverConfig.dataPath) : null);
      if (!repo || !clock || !storeDir) throw new Error('IAM needs the repository, the clock and the store directory from the route services.');

      const credentialStore = createCredentialStore({ storeDir, fs: iamFs, clock });
      const credentialWriter = createCredentialWriter({ store: credentialStore });
      const sessionStore = createSessionStore({ storeDir, clock, fs: iamFs, logger });
      const providers = createProviders({
        config,
        findUserByEmail: (email) => repo.list('users', {}).find((user) => String(user?.email ?? '').toLowerCase() === email) ?? null,
        credentialFor,
      });
      const sessions = createSessionMiddleware({ config, store: sessionStore, credentialFor, repo, clock, live, logger, buildActor });
      const limiter = createSignInLimiter({ clock });
      // @spec IAM-VIS-035, IAM-VIS-043
      live?.addDerivedRefs?.((actor, entry) => derivedCareNavigatorRefs(actor, entry, repo));
      // Writes Across IAM Files step 5: once a deactivation or a sign out
      // everywhere is durable, its sessions are revoked (event, streams, records).
      // @spec IAM-ADMIN-015, IAM-ADMIN-019, IAM-TXN-006, IAM-SESS-005, IAM-SESS-008
      repo.onCommit?.((payload) => {
        const revocation = userService.takeRevocation(payload?.requestId ?? null);
        if (revocation) void sessions.revokeUserSessions(revocation.userId, { reason: revocation.reason });
      });

      const parts = {
        loaded: false,
        credentialsLoaded: false,
        startupCredentials,
        repo,
        clock,
        logger,
        storeDir,
        credentialStore,
        credentialWriter,
        sessionStore,
        providers,
        sessions,
        limiter,
        ready: null,
      };
      started = parts;

      // IAM-BOOT-005: judged now from the file startup validation read, so the
      // error is logged before the server listens; otherwise once IAM's load ends.
      let administratorsLogged = false;
      function logNoUsableAdministrator() {
        if (administratorsLogged || !administrators.noUsableAdministrator()) return;
        administratorsLogged = true;
        logger?.error?.('No usable Administrator exists: no active Administrator can sign in. Stop the server and run `npm run iam:admin` to restore Administrator access.', {
          details: { noUsableAdministrator: true },
        });
      }
      if (startupCredentials) logNoUsableAdministrator();

      parts.ready = (async () => {
        const document = await credentialStore.load();
        parts.credentialsLoaded = true;
        if (document) {
          try {
            await credentialStore.writeBackup('startup');
          } catch (error) {
            logger?.warn?.('The startup credential backup could not be written.', { details: { message: String(error?.message ?? error) } });
          }
          // IAM-BOOT-003: an entry with no password for each user found without one; it grants nothing.
          const withEntry = new Set(document.credentials.map((entry) => entry.userId));
          const missing = repo
            .list('users', {})
            .map((user) => user.id)
            .filter((id) => !withEntry.has(id));
          if (missing.length > 0) await credentialWriter.addMissingEntries(missing);
        }
        await sessionStore.load();
        parts.loaded = true;
        logNoUsableAdministrator();
      })();
      // A failed load is reported on every request that waits for it; keep it from being unhandled here.
      parts.ready.catch((error) => {
        logger?.error?.('IAM could not load its credential or session file.', { details: { message: String(error?.message ?? error) } });
      });
      return parts;
    }

    /**
     * Builds IAM's parts for an offline run (the seed generator): the
     * credential document in memory, starting empty, and no session file.
     */
    // @spec IAM-SEED-001, IAM-SEED-004, IAM-SEED-005, DATA-SEED-025
    async function startOffline({ repo, clock, logger = null } = {}) {
      if (started) throw new Error('IAM is already started.');
      if (!repo || !clock) throw new Error('IAM needs the repository and the clock to start offline.');
      const storeDir = platform.config?.storeDir ?? (platform.config?.dataPath ? dirname(platform.config.dataPath) : 'offline');
      const credentialStore = createCredentialStore({ storeDir, fs: memoryFiles(), clock });
      const credentialWriter = createCredentialWriter({ store: credentialStore });
      started = {
        loaded: true,
        credentialsLoaded: true,
        startupCredentials: null,
        repo,
        clock,
        logger,
        storeDir,
        credentialStore,
        credentialWriter,
        sessionStore: { sessionsOfUser: () => [] },
        providers: null,
        sessions: null,
        limiter: null,
        ready: Promise.resolve(),
      };
      return Object.freeze({ credentialWriter, credentials: () => credentialStore.current() ?? emptyCredentialsDocument() });
    }
    platform.provide('iam.startOffline', startOffline);

    /** The parts the auth routes use (server/routes/auth.js header). */
    function routeDeps(parts) {
      return {
        ready: parts.ready,
        config,
        repo: parts.repo,
        clock: parts.clock,
        logger: parts.logger,
        providers: parts.providers,
        limiter: parts.limiter,
        sessions: parts.sessions,
        credentialFor,
        credentialWriter: parts.credentialWriter,
        signInAudit,
        buildActor,
      };
    }

    platform.routes((router, services) => publicAuthRoutes(router, routeDeps(start(services))), { public: true });
    // The link endpoints run ahead of DATA's generic action routes, with the session checks first (server/routes/users.js).
    platform.routes(
      (router, services) => {
        start(services);
        userLinkRoutes(router, services, { sessionMiddleware, takeIssuedLinks: userService.takeIssuedLinks, canPerform });
      },
      { public: true },
    );
    platform.routes((router, services) => sessionAuthRoutes(router, routeDeps(start(services))), { public: false });
  }

  return Object.freeze({ key: 'iam', register });
}

/**
 * The production entry: IAM's settings from `process.env`, IAM's files
 * through node:fs/promises.
 * @param {object} platform
 */
export function register(platform) {
  return createIamComponent({ env: process.env }).register(platform);
}
