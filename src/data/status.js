// The client data layer's workspace status objects (data-platform design,
// Client Data Layer, Status data): loadStatus, saveStatus and liveStatus, each
// its own frozen object, plus the client health object (V1.201 #14) and the
// server-adjusted current time. saveStatus is built by the intents module
// (intents.js) and published here through setSaveStatus.
//
//   createStatusStore() -> { getLoadStatus, getSaveStatus, getLiveStatus,
//     getClientHealth, setLoadStatus, setSaveStatus, setLiveStatus,
//     setClientHealth, resetLive, subscribe, dispose }
//   serverNowMs(liveStatus) -> browser time plus liveStatus.serverOffsetMs

const STALE_AFTER_MS = 120_000;

/** loadStatus before the first workspace load ends. */
export const INITIAL_LOAD_STATUS = Object.freeze({ state: 'loading', lastLoadedAtIso: null, lastFailure: null });

const INITIAL_SAVE_STATUS = Object.freeze({ state: 'idle', lastSavedAtIso: null, intents: Object.freeze({}) });

export const INITIAL_LIVE_STATUS = Object.freeze({
  state: 'connecting',
  lastConfirmedAtIso: null,
  storeEpoch: null,
  storeRev: null,
  isLeader: false,
  stale: false,
  serverOffsetMs: 0,
});

/**
 * The "now" every client comparison of a stored instant uses: browser time
 * plus the server offset, in epoch milliseconds.
 * @param {{ serverOffsetMs: number }} liveStatus
 */
// @spec DATA-STATUS-021
export function serverNowMs(liveStatus) {
  return Date.now() + (liveStatus?.serverOffsetMs ?? 0);
}

/**
 * @param {{ clientAppVersion?: string }} [options]
 */
// @spec DATA-STATUS-001, DATA-STATUS-003, DATA-STATUS-002, DATA-STATUS-004, DATA-STATUS-017, DATA-STATUS-018, DATA-STATUS-022, DATA-STATUS-023
export function createStatusStore({ clientAppVersion = null } = {}) {
  let loadStatus = INITIAL_LOAD_STATUS;
  let saveStatus = INITIAL_SAVE_STATUS;
  let liveStatus = INITIAL_LIVE_STATUS;
  let health = {
    clientAppVersion,
    serverAppVersion: null,
    bootedAtIso: new Date().toISOString(),
    lastSuccessfulSaveAtIso: null,
    lastSyncError: null,
  };
  let clientHealth = buildHealth();
  let staleTimer = null;
  const listeners = new Set();

  function buildHealth() {
    return Object.freeze({
      ...health,
      versionMismatch: Boolean(health.serverAppVersion && health.clientAppVersion && health.serverAppVersion !== health.clientAppVersion),
      lastSuccessfulLoadAtIso: loadStatus.lastLoadedAtIso,
      liveStatus,
    });
  }

  function publish() {
    clientHealth = buildHealth();
    for (const listener of [...listeners]) listener();
  }

  /** stale is true once lastConfirmedAtIso is more than 120 s old; a timer flips it when that moment passes. */
  function scheduleStale() {
    clearTimeout(staleTimer);
    staleTimer = null;
    if (!liveStatus.lastConfirmedAtIso || liveStatus.stale) return;
    const due = Date.parse(liveStatus.lastConfirmedAtIso) + STALE_AFTER_MS - Date.now();
    staleTimer = setTimeout(() => {
      liveStatus = Object.freeze({ ...liveStatus, stale: true });
      publish();
    }, Math.max(due, 0) + 1);
  }

  return {
    getLoadStatus: () => loadStatus,
    getSaveStatus: () => saveStatus,
    getLiveStatus: () => liveStatus,
    getClientHealth: () => clientHealth,
    setLoadStatus(next) {
      loadStatus = Object.freeze({
        state: next.state,
        lastLoadedAtIso: next.lastLoadedAtIso ?? null,
        lastFailure: next.lastFailure ?? null,
      });
      publish();
    },
    /** Publish the intents module's new saveStatus (a frozen object, replaced on each change). */
    setSaveStatus(next) {
      if (next === saveStatus) return;
      saveStatus = next;
      publish();
    },
    /** Merge `patch` into liveStatus; `stale` is derived from lastConfirmedAtIso. */
    setLiveStatus(patch) {
      const next = { ...liveStatus, ...patch };
      next.stale = Boolean(next.lastConfirmedAtIso) && Date.now() - Date.parse(next.lastConfirmedAtIso) > STALE_AFTER_MS;
      if (Object.keys(next).every((key) => next[key] === liveStatus[key])) return;
      liveStatus = Object.freeze(next);
      scheduleStale();
      publish();
    },
    /** Merge `patch` into the client health fields (serverAppVersion, lastSuccessfulSaveAtIso, lastSyncError). */
    setClientHealth(patch) {
      health = { ...health, ...patch };
      publish();
    },
    /** Back to the signed-out values: a new user starts from connecting and offset 0. */
    resetLive() {
      clearTimeout(staleTimer);
      staleTimer = null;
      liveStatus = INITIAL_LIVE_STATUS;
      health = { ...health, lastSyncError: null };
      publish();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    dispose() {
      clearTimeout(staleTimer);
      listeners.clear();
    },
  };
}
