// The client boot and load lifecycle (data-platform design, Client Data
// Layer, Boot and load lifecycle, Status data, Live Updates; shell-and-
// navigation design, Boot and Session States; identity-access design, Client
// behavior; decision G35). One boot per page load: it checks the session,
// holds the branding, loads the workspace, runs the live stream, the cache,
// the intents and the notification summary for the signed-in user, handles
// expiry, re-authentication, refreshes, session events, an unavailable store
// and a switched browser user, and signs out.
//
//   createBoot({ fetch, BroadcastChannel, EventSource, locks, reload, timeouts }) -> boot
//   useBoot(boot) -> snapshot (React, through useSyncExternalStore)
//
// Snapshot: { state, user, branding, bootstrap, failure, stillLoading,
// nextHealthCheckAtIso, userSwitched, systemState, accessUpdatedAtIso,
// signedOutReason, loadStatus, saveStatus, liveStatus, clientHealth }, a new
// frozen object on each change. state is one of checking_session, signed_out,
// booting, ready, load_failed, store_unavailable, session_expired,
// revalidating, refreshing (DATA's Booting entered from Ready).
//
// Members besides the slice-2 ones: reauthenticate(password) (only in
// session_expired), reloadData(), cache (taken afresh: a dropped cache is
// replaced; records held by dirty forms stay held), intents (publishing
// saveStatus), notifications (null until the first workspace load of a user,
// which starts it), signOut({ confirmDiscard }) (DATA's pending-intent rule)
// and setSignedOutGate(gate) (the shell's gate before a signed_out clear, G64).

import { useSyncExternalStore } from 'react';

import { myWorkQueriesFor } from '../shell/myWorkQueries.js';
import { APP_VERSION } from '../ui/brand.js';
import { ApiError, createApiClient } from './api.js';
import { createCache } from './cache.js';
import { createIntents } from './intents.js';
import { createLiveClient } from './live.js';
import { createNotificationStore } from './notifications.js';
import { createStatusStore, INITIAL_LOAD_STATUS, serverNowMs } from './status.js';

const AUTH_CHANNEL = 'datumline-auth';
const SIGNED_OUT_MESSAGE = 'signed-out';
const SESSION_PATHS = new Set(['/api/auth/me', '/api/auth/login', '/api/auth/activity']);
const STILL_LOADING_MS = 10000;
const HEALTH_DELAYS_MS = [5000, 10000, 20000, 30000];
const ORGANIZATION_MISSING = 'Organization settings are missing';
const REQUIRED_PARTS = ['user', 'programs', 'users', 'appVersion', 'storeEpoch'];
const ACCESS_REASONS = new Set(['role_changed', 'programs_changed']);
const CLEAR_REASONS = new Set(['deactivated', 'signed_out']);
const UI_LIVE_EVENTS = new Set(['change', 'system', 'resync', 'connect']);
// The collections the bootstrap carries that an activation changes in session (DATA-LIVE-043).
const BOOTSTRAP_COLLECTIONS = new Set(['programCalendars', 'breachCategories']);

function nonEmpty(value) {
  return typeof value === 'string' && value.trim() !== '';
}

/** The message naming the first required bootstrap part that is absent, or null. */
function missingPart(data) {
  if (!data || typeof data !== 'object') return 'The workspace data is missing';
  for (const part of REQUIRED_PARTS.slice(0, 3)) {
    if (data[part] == null) return `The workspace data is missing "${part}"`;
  }
  const organization = data.settings?.organization;
  if (!organization || !nonEmpty(organization.name) || !nonEmpty(organization.endorsementLine)) return ORGANIZATION_MISSING;
  for (const part of REQUIRED_PARTS.slice(3)) {
    if (data[part] == null) return `The workspace data is missing "${part}"`;
  }
  return null;
}

function failureOf(error) {
  return Object.freeze({
    code: error.code,
    status: error.status ?? 0,
    message: error.message,
    requestId: error.requestId ?? null,
    fields: error.fields ?? {},
    details: error.details ?? {},
    atIso: new Date().toISOString(),
  });
}

function pathnameOf(path) {
  return String(path).split(/[?#]/)[0];
}

/**
 * @param {{ fetch: typeof fetch, BroadcastChannel?: typeof BroadcastChannel, EventSource?: typeof EventSource,
 *   locks?: LockManager, reload: () => void, timeouts?: { readMs: number, actionMs: number } }} options
 */
// @spec UI-NAV-BOOT-001, UI-NAV-BOOT-003, UI-NAV-BOOT-004, UI-NAV-BOOT-005, UI-NAV-BOOT-006, UI-NAV-BOOT-010, UI-NAV-BOOT-011
// @spec UI-NAV-BOOT-012, UI-NAV-BOOT-014, UI-NAV-BOOT-015, UI-NAV-BOOT-016, UI-NAV-BOOT-025, UI-NAV-BOOT-028
// @spec UI-NAV-BOOT-035, UI-NAV-BOOT-037, UI-NAV-BOOT-038, UI-NAV-BOOT-039, UI-NAV-BOOT-040, UI-NAV-BOOT-044, UI-NAV-BOOT-046
// @spec UI-NAV-BOOT-019, UI-NAV-BOOT-021, UI-NAV-BOOT-022, UI-NAV-BOOT-023, UI-NAV-BOOT-024, UI-NAV-BOOT-030
// @spec UI-NAV-BOOT-033, UI-NAV-BOOT-034, UI-NAV-BOOT-042, UI-NAV-BOOT-043
// @spec DATA-LOAD-002, DATA-LOAD-003, DATA-LOAD-004, DATA-LOAD-005, DATA-LOAD-014, DATA-LOAD-015, DATA-LOAD-016
// @spec DATA-LOAD-020, DATA-LOAD-021, DATA-LOAD-022, DATA-LOAD-029, DATA-LIVE-028, DATA-STATUS-001
// @spec DATA-LOAD-006, DATA-LOAD-007, DATA-LOAD-008, DATA-LOAD-009, DATA-LOAD-010, DATA-LOAD-011, DATA-LOAD-012
// @spec DATA-LOAD-013, DATA-LOAD-017, DATA-LOAD-033, DATA-LOAD-034, DATA-STATUS-015, DATA-STATUS-019, DATA-STATUS-020
// @spec DATA-LIVE-021, DATA-LIVE-022, DATA-LIVE-026, DATA-LIVE-027, DATA-LIVE-037, SLA-CLOCK-001
// @spec IAM-CLIENT-001, IAM-CLIENT-002, IAM-CLIENT-003, IAM-CLIENT-007, IAM-CLIENT-027, IAM-CLIENT-028, IAM-CLIENT-029
// @spec IAM-CLIENT-008, IAM-CLIENT-011, IAM-CLIENT-012, IAM-CLIENT-019, IAM-CLIENT-020, IAM-CLIENT-021, IAM-CLIENT-022
// @spec IAM-CLIENT-025, IAM-CLIENT-031, IAM-IDLE-013, IAM-IDLE-014
// @spec UI-NAV-SESSION-001, UI-NAV-SESSION-002, UI-NAV-SESSION-005, UI-NAV-SESSION-015, UI-NAV-SESSION-016
// @spec UI-NAV-SESSION-009, UI-NAV-SESSION-010, UI-NAV-SESSION-011, UI-NAV-SESSION-012, UI-DS-BRAND-002, UI-DS-BRAND-007
export function createBoot({ fetch, BroadcastChannel, EventSource, locks, reload, timeouts }) {
  const api = createApiClient({ fetch, timeouts });
  const status = createStatusStore({ clientAppVersion: APP_VERSION });
  const listeners = new Set();
  const liveListeners = new Set(); // onLiveEvent subscribers (UI screens)
  // The cache, the summary store and the live client read and send through
  // the boot without its Ready gate: queries run while booting and refreshing.
  const internalApi = {
    get: (path, options) => send('GET', path, undefined, options),
    post: (path, body, options) => send('POST', path, body, options),
  };

  let core = {
    state: 'checking_session',
    user: null,
    branding: null,
    bootstrap: null,
    failure: null,
    stillLoading: false,
    nextHealthCheckAtIso: null,
    userSwitched: null,
    systemState: null,
    accessUpdatedAtIso: null,
    signedOutReason: null,
    signedOutMessage: null,
    idle: null,
  };
  let snapshot = build();
  let disposed = false;
  let loadSeq = 0;
  let loadController = null;
  let stillTimer = null;
  let healthTimer = null;
  let healthStep = 0;
  // Bumped by every bootstrap, so a slower public branding read never overwrites its organization.
  let brandingRev = 0;
  let cache = createCache({ api: internalApi, storeEpoch: () => storeEpoch });
  let notifications = null;
  let live = null;
  let storeEpoch = null; // the epoch of the held bootstrap
  const pastEpochs = new Set(); // epochs this tab moved away from: an answer under one is late, not a new store
  let unheldEpoch = null; // a new epoch seen outside Ready (Revalidating): the refresh waits for Ready
  let signedOutGate = null; // the shell's gate for a signed_out session event (setSignedOutGate)
  let signingOutBehindGate = false; // the gate was asked and has not answered
  let logoutInFlight = false; // this tab's own logout request is sent and not answered

  status.subscribe(publish);

  // Another tab signed out: through the shell's gate when set, as a signed_out session event (no sign-in statement).
  // @spec IAM-CLIENT-029, DATA-LOAD-037, IAM-CLIENT-032
  const channel = BroadcastChannel ? new BroadcastChannel(AUTH_CHANNEL) : null;
  if (channel) {
    channel.onmessage = (event) => {
      if (event.data?.type === 'idle') {
        takeIdleDeadline(event.data.expiresAtIso);
        return;
      }
      if (event.data !== SIGNED_OUT_MESSAGE) return;
      if (signedOutGate && core.user) gateSignedOut({ signedOutReason: null });
      else clearToSignedOut();
    };
  }

  function build() {
    return Object.freeze({
      ...core,
      // Refreshing keeps the held bootstrap on screen until the new one replaces it (DATA-LOAD-035).
      bootstrap: core.state === 'ready' || core.state === 'refreshing' ? core.bootstrap : null,
      loadStatus: status.getLoadStatus(),
      saveStatus: status.getSaveStatus(),
      liveStatus: status.getLiveStatus(),
      clientHealth: status.getClientHealth(),
    });
  }

  function publish() {
    if (disposed) return;
    snapshot = build();
    for (const listener of [...listeners]) listener();
  }

  function set(patch, loadStatus) {
    if (disposed) return;
    core = { ...core, ...patch };
    if (loadStatus) status.setLoadStatus(loadStatus); // publishes through the status subscription
    else publish();
    if (patch.state === 'ready' && unheldEpoch) {
      const epoch = unheldEpoch;
      unheldEpoch = null;
      checkEpoch(epoch);
    }
  }

  function stopTimers() {
    clearTimeout(stillTimer);
    clearTimeout(healthTimer);
    stillTimer = null;
    healthTimer = null;
  }

  function abandonLoad() {
    loadSeq += 1;
    loadController?.abort();
    loadController = null;
  }

  function stopLive() {
    live?.stop();
    live = null;
  }

  /**
   * Discard the cache (a new, empty one takes its place) and, with `intentsToo`,
   * every intent. Records held by a dirty form stay held in the new cache, with
   * their copies unless the store epoch changed (versions of another epoch do
   * not compare); dropping the user's data drops the holds too.
   */
  function dropCache({ intentsToo = false, epochChanged = false } = {}) {
    const holds = intentsToo ? [] : cache.holdsState().map((hold) => (epochChanged ? { key: hold.key } : hold));
    cache.drop();
    cache = createCache({ api: internalApi, holds, storeEpoch: () => storeEpoch });
    if (intentsToo) boot.intents.clear();
  }

  /** Forget everything held for the signed-in user: stream, summary, cache and intents. */
  function dropUserData() {
    stopLive();
    notifications?.dispose();
    notifications = null;
    dropCache({ intentsToo: true });
    status.resetLive();
    storeEpoch = null;
  }

  function switchUser(other) {
    abandonLoad();
    stopTimers();
    stopLive();
    set({ userSwitched: Object.freeze({ id: other?.id ?? null, name: other?.name ?? '', role: other?.role ?? null }) });
  }

  /** The idle deadline of a SessionInfo: null while the timeout is off (IAM-IDLE-014). */
  function takeSession(session) {
    const timeoutMinutes = session?.idleTimeoutMinutes ?? null;
    const expiresAtIso = session?.idleExpiresAtIso ?? null;
    const idle = timeoutMinutes && expiresAtIso ? { timeoutMinutes, expiresAtIso } : null;
    if (idle?.expiresAtIso !== core.idle?.expiresAtIso || idle?.timeoutMinutes !== core.idle?.timeoutMinutes) set({ idle });
  }

  /** Another tab's activity moved the shared session's deadline: only ever later (IAM-IDLE-014). */
  function takeIdleDeadline(expiresAtIso) {
    if (!core.idle || typeof expiresAtIso !== 'string' || !(Date.parse(expiresAtIso) > Date.parse(core.idle.expiresAtIso))) return;
    set({ idle: { ...core.idle, expiresAtIso } });
  }

  /** 401 UNAUTHENTICATED while the workspace is held: branch on details.reason (IAM-CLIENT-011). */
  // @spec DATA-LOAD-040, DATA-LOAD-041
  function unauthenticated(error) {
    if (error.details?.reason === 'deactivated') {
      clearToSignedOut({ signedOutReason: 'deactivated' });
      return;
    }
    abandonLoad();
    stopTimers();
    // The user is leaving, in this tab or another: never ask them to sign in again (the server ends the session before it answers logout).
    if (logoutInFlight || signingOutBehindGate) return;
    // Clearing the screen is the purpose of the idle timeout: no re-authentication, no kept edits (IAM-IDLE-013).
    if (error.details?.reason === 'idle_expired') {
      clearToSignedOut({ signedOutReason: 'idle_expired', signedOutMessage: error.message });
      return;
    }
    set({ state: 'session_expired', failure: failureOf(error), stillLoading: false });
  }

  /** Every request of the boot: refused unsent once the browser user switched. */
  async function send(method, path, body, options) {
    if (core.userSwitched) {
      throw new ApiError({ code: 'USER_SWITCHED', message: 'This browser is now signed in as someone else. Reload to continue.' });
    }
    try {
      const result = method === 'GET' ? await api.get(path, options) : await api.post(path, body, options);
      const sessionUser = pathnameOf(path) === '/api/auth/me' ? result?.data?.user : null;
      if (SESSION_PATHS.has(pathnameOf(path))) takeSession(result?.data?.session);
      if (core.user && sessionUser && sessionUser.id !== core.user.id) switchUser(sessionUser);
      checkEpoch(result?.meta?.storeEpoch);
      return result;
    } catch (error) {
      const holding = core.user && !core.userSwitched && (core.state === 'ready' || core.state === 'refreshing');
      if (error.code === 'SESSION_USER_CHANGED' && core.user && !core.userSwitched) switchUser(error.details?.sessionUser);
      else if (error.code === 'STORE_UNAVAILABLE' && core.state === 'ready') enterStoreUnavailable(error);
      else if (error.status === 401 && error.code === 'UNAUTHENTICATED' && holding) unauthenticated(error);
      throw error;
    }
  }

  /**
   * A storeEpoch other than the held bootstrap's (and not one already left
   * behind) means the store was replaced: refresh while Ready; seen in any
   * other state of a held workspace (Revalidating), refresh on reaching Ready.
   */
  // @spec DATA-LOAD-017, DATA-LOAD-030
  function checkEpoch(epoch) {
    if (!storeEpoch || typeof epoch !== 'string' || epoch === storeEpoch || pastEpochs.has(epoch)) return;
    if (core.state === 'ready') refresh();
    else unheldEpoch = epoch;
  }

  function readBranding() {
    const rev = brandingRev;
    send('GET', '/api/public/branding').then(
      (body) => {
        const branding = body?.data;
        if (rev === brandingRev && branding) {
          set({
            branding: Object.freeze({
              organizationName: branding.organizationName,
              endorsementLine: branding.endorsementLine,
              supportContact: branding.supportContact ?? '',
            }),
          });
        }
      },
      () => {}, // a failed read leaves the held branding unchanged
    );
  }

  function enterStoreUnavailable(error) {
    abandonLoad();
    stopTimers();
    healthStep = 0;
    set({ state: 'store_unavailable', failure: failureOf(error), stillLoading: false });
    scheduleHealthCheck();
  }

  function scheduleHealthCheck() {
    const delay = HEALTH_DELAYS_MS[Math.min(healthStep, HEALTH_DELAYS_MS.length - 1)];
    healthStep += 1;
    set({ nextHealthCheckAtIso: new Date(Date.now() + delay).toISOString() });
    healthTimer = setTimeout(checkHealth, delay);
  }

  async function checkHealth() {
    clearTimeout(healthTimer);
    healthTimer = null;
    let health = null;
    try {
      health = await send('GET', '/api/health');
    } catch {
      // no answer counts as still unavailable
    }
    if (disposed || core.state !== 'store_unavailable' || core.userSwitched) return;
    if (health && typeof health.status === 'string' && health.status !== 'unavailable') {
      set({ nextHealthCheckAtIso: null });
      // Entered before a session was known (sign-in or the session check): check the session again.
      await (core.user ? loadWorkspace({ recovering: true }) : start());
    } else {
      scheduleHealthCheck();
    }
  }

  function loadFailed(error) {
    stopTimers();
    const failure = failureOf(error);
    set(
      { state: 'load_failed', failure, stillLoading: false, bootstrap: null },
      { state: 'failed', lastLoadedAtIso: status.getLoadStatus().lastLoadedAtIso, lastFailure: failure },
    );
  }

  /**
   * Booting (or Refreshing, entered from Ready): GET /api/bootstrap with one
   * automatic retry after a timeout, then Ready or LoadFailed. A first boot
   * (any Booting not entered from Ready or StoreUnavailable: start, sign-in,
   * Retry from LoadFailed, revalidation to another user) also waits on the
   * My Work queries; a boot entered from Ready (refreshing) or StoreUnavailable
   * (recovering) reaches Ready on the bootstrap alone and refetches them in
   * the background.
   */
  async function loadWorkspace({ refreshing = false, recovering = false } = {}) {
    abandonLoad();
    stopTimers();
    const seq = loadSeq;
    const controller = new AbortController();
    loadController = controller;
    set(
      { state: refreshing ? 'refreshing' : 'booting', failure: null, stillLoading: false, nextHealthCheckAtIso: null, ...(refreshing ? {} : { bootstrap: null }) },
      { state: 'loading', lastLoadedAtIso: status.getLoadStatus().lastLoadedAtIso, lastFailure: null },
    );
    stillTimer = setTimeout(() => set({ stillLoading: true }), STILL_LOADING_MS);
    // The summary loads in parallel with the workspace and never gates Ready (UI-NAV-BOOT-011).
    if (!notifications) notifications = createNotificationStore({ api: internalApi, userId: core.user.id });

    let body;
    for (let attempt = 1; ; attempt += 1) {
      try {
        body = await send('GET', '/api/bootstrap', undefined, { signal: controller.signal });
        // @spec DATA-STATUS-026
        const atMs = Date.parse(body?.meta?.atIso);
        if (!Number.isNaN(atMs)) status.setLiveStatus({ serverOffsetMs: atMs - Date.now() });
        break;
      } catch (error) {
        if (seq !== loadSeq || core.userSwitched) return;
        if (error.code === 'REQUEST_TIMEOUT' && attempt === 1) continue;
        loadFailed(error);
        return;
      }
    }
    if (seq !== loadSeq) return;
    const missing = missingPart(body?.data);
    if (missing) {
      loadFailed(new ApiError({ code: 'BOOTSTRAP_INCOMPLETE', status: 200, message: missing }));
      return;
    }
    // The new epoch is the cache's before any read of this boot lands in it.
    if (storeEpoch && body.data.storeEpoch !== storeEpoch) {
      pastEpochs.add(storeEpoch);
      boot.intents.failAllForEpochChange();
      dropCache({ epochChanged: true });
    }
    storeEpoch = body.data.storeEpoch;
    const myWorkKeys = myWorkQueriesFor(core.user.role);
    const firstBoot = !refreshing && !recovering;
    // The first boot reaches Ready only with My Work loaded; its failure is the boot failure.
    // @spec UI-WORK-STATE-001, UI-WORK-STATE-002
    if (firstBoot) {
      try {
        for (const key of myWorkKeys) await cache.fetchQuery(key, { fresh: true });
      } catch (error) {
        if (seq !== loadSeq || core.userSwitched) return;
        loadFailed(error);
        return;
      }
      if (seq !== loadSeq) return;
    }
    const organization = body.data.settings.organization;
    brandingRev += 1;
    stopTimers();
    loadController = null;
    status.setLiveStatus({ storeEpoch: body.data.storeEpoch, storeRev: body.data.storeRev ?? null });
    status.setClientHealth({ serverAppVersion: body.data.appVersion });
    set(
      {
        state: 'ready',
        bootstrap: body.data,
        failure: null,
        stillLoading: false,
        branding: Object.freeze({
          organizationName: organization.name,
          endorsementLine: organization.endorsementLine,
          supportContact: organization.supportContact ?? '',
        }),
      },
      { state: 'loaded', lastLoadedAtIso: new Date().toISOString(), lastFailure: null },
    );
    startUserServices();
    if (!firstBoot) {
      for (const key of myWorkKeys) cache.fetchQuery(key, { fresh: true, background: true }).catch(() => {}); // the failure is the query's own (StaleMarker)
    }
  }

  /** Once Ready for a user: the live stream, kept until that user's data is dropped. */
  function startUserServices() {
    const userId = core.user.id;
    if (!live) {
      live = createLiveClient({ api: internalApi, getCache: () => cache, status, userId, EventSource, locks, BroadcastChannel, onEvent: liveEvent });
      live.start();
    }
  }

  /**
   * Ready --> Refreshing: drop the cache and run the bootstrap again (after the
   * session check for an access change), holding the last bootstrap meanwhile.
   * @spec DATA-LOAD-035
   */
  async function refresh({ accessChanged = false } = {}) {
    if (core.state !== 'ready') return;
    dropCache();
    if (accessChanged) {
      abandonLoad();
      const seq = loadSeq;
      set({ state: 'refreshing', accessUpdatedAtIso: new Date().toISOString() });
      let me;
      try {
        me = await send('GET', '/api/auth/me');
      } catch (error) {
        if (seq === loadSeq && core.state === 'refreshing' && !core.userSwitched) loadFailed(error);
        return;
      }
      if (seq !== loadSeq || core.userSwitched || core.state !== 'refreshing') return;
      set({ user: me.data.user });
    }
    await loadWorkspace({ refreshing: true });
  }

  /**
   * An activation changed the program calendars or breach categories the
   * bootstrap carries: read it again in the background and replace the held
   * copy, keeping the cache and Ready. A failure keeps the held bootstrap; an
   * answer a later load overtook, or one under an epoch other than the held
   * one (a left-behind epoch; a new one already started its refresh in send),
   * is ignored.
   */
  // @spec DATA-LIVE-043
  function refetchBootstrap() {
    if (core.state !== 'ready' || core.userSwitched) return;
    const seq = loadSeq;
    send('GET', '/api/bootstrap').then(
      (body) => {
        const data = body?.data;
        if (seq !== loadSeq || core.state !== 'ready' || core.userSwitched) return;
        if (missingPart(data) || data.storeEpoch !== storeEpoch) return;
        set({ bootstrap: data });
      },
      () => {}, // the held bootstrap stays
    );
  }

  /** What the live client hands the boot. */
  function liveEvent(type, payload = {}) {
    switch (type) {
      case 'connect':
        notifications?.refetch();
        break;
      case 'stream_error':
        // The stream failed: the session check finds a switched user or an expired session.
        if (core.state === 'ready') send('GET', '/api/auth/me').catch(() => {});
        break;
      case 'change':
        if ((payload.changes ?? []).some((ref) => ref.collection === 'notifications')) notifications?.refetchSoon();
        checkEpoch(payload.storeEpoch);
        if ((payload.changes ?? []).some((ref) => BOOTSTRAP_COLLECTIONS.has(ref.collection))) refetchBootstrap();
        break;
      case 'heartbeat':
        checkEpoch(payload.storeEpoch);
        break;
      case 'system':
        status.setClientHealth({ serverAppVersion: payload.appVersion ?? status.getClientHealth().serverAppVersion });
        set({ systemState: payload.state ?? null });
        checkEpoch(payload.storeEpoch);
        break;
      case 'resync':
        notifications?.refetch();
        refresh();
        break;
      case 'session':
        if (ACCESS_REASONS.has(payload.reason)) refresh({ accessChanged: true });
        else if (payload.reason === 'signed_out' && signedOutGate) gateSignedOut();
        else if (CLEAR_REASONS.has(payload.reason)) clearToSignedOut({ signedOutReason: payload.reason });
        break;
      default:
        break;
    }
    if (UI_LIVE_EVENTS.has(type)) {
      for (const listener of [...liveListeners]) {
        try {
          listener(type, payload);
        } catch (error) {
          console.error(error); // one failing screen never stops the boot or the others
        }
      }
    }
  }

  /** `signed_out` (or another tab's `signed-out`) with the shell's gate set: clear only after the gate resolves (or fails), once per burst. */
  async function gateSignedOut({ signedOutReason = 'signed_out' } = {}) {
    if (signingOutBehindGate) return;
    signingOutBehindGate = true;
    const user = core.user;
    try {
      await signedOutGate({ reason: 'signed_out' });
    } catch (error) {
      console.error(error); // a failing gate never keeps a signed-out session on screen
    }
    signingOutBehindGate = false;
    // Cleared meanwhile (deactivated, another tab): nothing left to clear.
    if (!disposed && core.user && core.user.id === user?.id) clearToSignedOut({ signedOutReason });
  }

  async function bootFor(user) {
    api.setExpectedUser(user.id);
    set({ user, signedOutReason: null, signedOutMessage: null, accessUpdatedAtIso: null });
    await loadWorkspace();
  }

  /** CheckingSession: GET /api/auth/me and GET /api/public/branding in parallel. */
  async function start() {
    abandonLoad();
    stopTimers();
    set({ state: 'checking_session', failure: null, nextHealthCheckAtIso: null });
    readBranding();
    let me;
    try {
      me = await send('GET', '/api/auth/me');
    } catch (error) {
      if (disposed) return;
      if (error.code === 'STORE_UNAVAILABLE') enterStoreUnavailable(error);
      else if (error.status === 401) set({ state: 'signed_out' });
      // No answer about the session: show the failure with Retry (which checks the session again).
      else loadFailed(error);
      return;
    }
    await bootFor(me.data.user);
  }

  function clearToSignedOut({ signedOutReason = null, signedOutMessage = null } = {}) {
    abandonLoad();
    stopTimers();
    dropUserData();
    signingOutBehindGate = false; // an unanswered gate belongs to the session just cleared
    api.setExpectedUser(null);
    set(
      {
        state: 'signed_out',
        user: null,
        bootstrap: null,
        failure: null,
        stillLoading: false,
        nextHealthCheckAtIso: null,
        userSwitched: null,
        systemState: null,
        accessUpdatedAtIso: null,
        signedOutReason,
        signedOutMessage,
        idle: null,
      },
      INITIAL_LOAD_STATUS,
    );
  }

  const boot = {
    start,

    intents: createIntents({
      api: { post: (path, body, options) => boot.post(path, body, options) },
      cache: { upsert: (...args) => cache.upsert(...args) }, // the current cache, also after a refresh replaced it
      onChange: (saveStatus) => status.setSaveStatus(saveStatus),
      nowMs: () => serverNowMs(status.getLiveStatus()),
    }),

    get cache() {
      return cache;
    },

    get notifications() {
      return notifications;
    },

    async signIn({ email, password }) {
      if (core.state !== 'signed_out') {
        throw new ApiError({ code: 'NOT_SIGNED_OUT', message: 'Sign-in is only available from the sign-in screen.' });
      }
      let body;
      try {
        body = await send('POST', '/api/auth/login', { email, password });
      } catch (error) {
        if (error.code === 'STORE_UNAVAILABLE') enterStoreUnavailable(error);
        throw error;
      }
      await bootFor(body.data.user);
    },

    /**
     * SessionExpired --> Revalidating: sign in again as the held user, then
     * GET /api/auth/me decides. The same user re-fetches every open query and
     * returns to Ready; another user drops the cache and intents and boots.
     */
    async reauthenticate(password) {
      if (core.state !== 'session_expired') {
        throw new ApiError({ code: 'NOT_SESSION_EXPIRED', message: 'Signing in again is only available after your session expired.' });
      }
      await send('POST', '/api/auth/login', { email: core.user.email, password });
      if (core.state !== 'session_expired') return;
      set({ state: 'revalidating', failure: null });
      let me;
      try {
        // Outside the switched-user check: in Revalidating another user is a new boot, not a banner.
        me = await api.get('/api/auth/me');
      } catch (error) {
        if (core.state === 'revalidating') set({ state: 'session_expired', failure: failureOf(error) });
        throw error;
      }
      if (core.state !== 'revalidating') return;
      const user = me.data.user;
      takeSession(me.data.session);
      if (user.id !== core.user.id) {
        dropUserData();
        await bootFor(user);
        return;
      }
      set({ user });
      // Submit stays unavailable (boot.post refuses outside Ready) until every open record is re-read,
      // the records held by dirty forms included: a held record whose version moved is marked
      // changedRemotely by the cache's version gate (the conflict state).
      const keys = new Set([...cache.mountedKeys(), ...cache.heldKeys()]);
      await Promise.allSettled([...keys].map((key) => cache.fetchQuery(key, { fresh: true })));
      notifications?.refetch();
      if (core.state === 'revalidating') set({ state: 'ready', failure: null });
    },

    /**
     * POST /api/auth/activity: moves the shared idle deadline and tells the
     * other tabs. Nothing is sent while the timeout is off.
     * @spec IAM-IDLE-008, IAM-IDLE-010, IAM-IDLE-014
     */
    async recordActivity() {
      if (!core.idle || core.state === 'signed_out') return;
      const body = await send('POST', '/api/auth/activity', {});
      takeSession(body?.data?.session);
      if (core.idle) channel?.postMessage({ type: 'idle', expiresAtIso: core.idle.expiresAtIso });
    },

    async retry() {
      if (core.state === 'store_unavailable') return checkHealth();
      if (core.state === 'booting' || core.state === 'load_failed') return core.user ? loadWorkspace() : start();
      return undefined;
    },

    /**
     * Re-read every mounted query and the notification summary (the paused banner's Reload data).
     * @spec UI-NAV-LIVE-005, DATA-LOAD-039
     */
    reloadData() {
      // Every mounted query, the role's My Work queries (held for the session even before a page mounts them) and the summary.
      const keys = new Set([...cache.mountedKeys(), ...(core.user ? myWorkQueriesFor(core.user.role) : [])]);
      for (const key of keys) cache.fetchQuery(key, { fresh: true }).catch(() => {});
      notifications?.refetch();
      // Screens that read outside the cache (report queries, lists read once) hear `reload` and read again.
      for (const listener of [...liveListeners]) {
        try {
          listener('reload', {});
        } catch (error) {
          console.error(error);
        }
      }
    },

    /**
     * Sign out after DATA's pending-intent rule: while Ready, wait for every
     * intent in flight; when any intent is failed, ask
     * `confirmDiscard([{ key, action, failure }])` once. A false answer keeps
     * the user signed in with the intents kept and resolves false; otherwise
     * broadcast, logout and clear, resolving true.
     * @spec DATA-LOAD-018, DATA-LOAD-019, IAM-CLIENT-026, IAM-CLIENT-028
     */
    async signOut({ confirmDiscard } = {}) {
      if (core.state === 'ready' && core.user && !core.userSwitched) await boot.intents.whenSettled();
      const signedIn = core.user && !core.userSwitched;
      if (signedIn && confirmDiscard) {
        const failed = boot.intents.pendingForSignOut();
        if (failed.length > 0 && !(await confirmDiscard(failed))) return false;
      }
      // Before the request: the server closes the live stream, which another tab may hold, before it answers.
      channel?.postMessage(SIGNED_OUT_MESSAGE);
      if (signedIn) {
        logoutInFlight = true;
        try {
          await api.post('/api/auth/logout', {});
        } catch {
          // The tab clears its data even when logout fails; a session that survived meets its session events.
        }
        logoutInFlight = false;
      }
      clearToSignedOut();
      return true;
    },

    /**
     * The shell's gate for a `signed_out` session event (G64): with a gate set
     * the boot awaits `gate({ reason: 'signed_out' })` (the forced-navigation
     * dialog) and clears to SignedOut only after it resolves; with none it
     * clears at once. `deactivated` always clears at once.
     * @spec DATA-LIVE-027, IAM-CLIENT-031
     */
    setSignedOutGate(gate) {
      signedOutGate = gate ?? null;
    },

    async reload() {
      abandonLoad();
      stopTimers();
      dropUserData();
      api.setExpectedUser(null);
      set(
        { state: 'checking_session', user: null, bootstrap: null, failure: null, stillLoading: false, nextHealthCheckAtIso: null, userSwitched: null },
        INITIAL_LOAD_STATUS,
      );
      reload();
    },

    get: (path, options) => send('GET', path, undefined, options),

    /** The one path of every create and action; samples the server clock from each non-replayed answer. */
    async post(path, body, options) {
      if (core.state !== 'ready' || core.userSwitched) {
        throw new ApiError({ code: 'NOT_READY', message: 'Nothing can be saved until your workspace has loaded.' });
      }
      const result = await send('POST', path, body, options);
      if (options?.idempotencyKey) {
        const nowMs = Date.now();
        const updatedAtMs = Date.parse(result?.data?.updatedAtIso);
        if (!result?.meta?.idempotentReplay && !Number.isNaN(updatedAtMs)) status.setLiveStatus({ serverOffsetMs: updatedAtMs - nowMs });
        status.setClientHealth({ lastSuccessfulSaveAtIso: new Date(nowMs).toISOString() });
      }
      return result;
    },

    getSnapshot: () => snapshot,

    /**
     * Live events for screens: listener(type, payload) after the boot's own
     * handling of change, system, resync and connect. Returns unsubscribe.
     * @spec UI-WORK-SYNC-001, UI-WORK-SYNC-002, UI-WORK-SYNC-003, UI-WORK-SYNC-008, DATA-LOAD-036
     */
    onLiveEvent(listener) {
      liveListeners.add(listener);
      return () => liveListeners.delete(listener);
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    dispose() {
      abandonLoad();
      stopTimers();
      stopLive();
      notifications?.dispose();
      status.dispose();
      disposed = true;
      listeners.clear();
      liveListeners.clear();
      channel?.close();
    },
  };
  return boot;
}

/**
 * The boot's current snapshot for a React component, re-rendering on change.
 * @param {ReturnType<typeof createBoot>} boot
 */
// @spec DATA-LOAD-001
export function useBoot(boot) {
  return useSyncExternalStore(boot.subscribe, boot.getSnapshot);
}
