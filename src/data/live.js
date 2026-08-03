// The client live-update stream (data-platform design, Live Updates: Stream
// behavior, One stream per browser; Shared conventions, Live update events;
// identity-access design, Client behavior; decision G40).
//
//   createLiveClient({ api, getCache, status, userId, EventSource, locks,
//     BroadcastChannel, onEvent }) -> { start(), stop() }
//
// Tabs of one browser profile elect a leader with the Web Locks lock
// "groundline:sse:<userId>", held for the tab's life. Only the leader opens
// GET /api/events?expectedUserId=<userId> (plus lastEventId on a handover,
// since EventSource cannot set Last-Event-ID itself) and rebroadcasts every
// event on BroadcastChannel("groundline:events:<userId>"); every tab applies
// the events. Without Web Locks each tab opens its own stream; without
// EventSource (jsdom) none is opened. After 60 s without a connection the
// leader polls GET /api/changes every 60 s until the stream is back.
//
// The live client applies change refs to the cache (summary refetch with
// ?ids=, a full projection with GET /api/<collection>/:id, eviction on
// `revoked` and meta.missing) and keeps liveStatus; it hands every event to
// the boot through onEvent(type, payload): 'connect', 'stream_error',
// 'change', 'heartbeat', 'system', 'session' and 'resync'.

const DOWN_BEFORE_POLL_MS = 60_000;
const POLL_EVERY_MS = 60_000;
const EVENT_TYPES = ['change', 'heartbeat', 'system', 'session', 'resync'];
const LIVE_STATE = 'live_state'; // the leader's connection state, for follower tabs

function groupBy(items, keyOf) {
  const groups = new Map();
  for (const item of items) {
    const key = keyOf(item);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  return groups;
}

/**
 * @param {{ api: { get: Function }, getCache: () => object, status: object, userId: string,
 *   EventSource?: typeof EventSource, locks?: LockManager, BroadcastChannel?: typeof BroadcastChannel,
 *   onEvent: (type: string, payload?: object) => void }} options
 */
// @spec IAM-CLIENT-005, IAM-CLIENT-030, DATA-LIVE-023, DATA-LIVE-024, DATA-LIVE-029, DATA-LIVE-030, DATA-LIVE-031
// @spec DATA-LIVE-032, DATA-LIVE-033, DATA-LIVE-035, DATA-LIVE-036, DATA-STATUS-004, DATA-STATUS-017, DATA-STATUS-019
// @spec SLA-CLOCK-001
export function createLiveClient({ api, getCache, status, userId, EventSource, locks, BroadcastChannel, onEvent }) {
  let stopped = false;
  let leader = false;
  let source = null;
  let channel = null;
  let lastEventId = null;
  let releaseLock = null;
  let lockAbort = null;
  let downTimer = null;
  let pollTimer = null;
  let checkedThisOutage = false;

  function setState(state) {
    status.setLiveStatus({ state });
    if (leader) post({ type: LIVE_STATE, data: { state } });
  }

  function post(message) {
    try {
      channel?.postMessage(message);
    } catch {
      // a closed channel: nothing to tell
    }
  }

  function confirm() {
    status.setLiveStatus({ lastConfirmedAtIso: new Date().toISOString() });
    status.setClientHealth({ lastSyncError: null });
  }

  /** Refetch each cached copy older than its ref, per shape (G40); evict revoked and missing records. */
  function applyRefs(changes) {
    const cache = getCache();
    const summaries = [];
    for (const ref of changes ?? []) {
      if (ref.op === 'revoked') {
        cache.evict(ref.collection, ref.id);
        continue;
      }
      const full = cache.getRecord(ref.collection, ref.id, 'full');
      if (full && Number(ref.version) > Number(full.version)) refetchFull(cache, ref);
      const summary = cache.getRecord(ref.collection, ref.id, 'summary');
      if (summary && Number(ref.version) > Number(summary.version)) summaries.push(ref);
    }
    for (const [collection, refs] of groupBy(summaries, (ref) => ref.collection)) {
      // shortcut: one ?ids= read per collection with no 200-ID chunking; a single event never carries that many refs of one collection.
      const ids = refs.map((ref) => encodeURIComponent(ref.id)).join(',');
      api.get(`/api/${collection}?ids=${ids}`, { background: true }).then(
        (body) => {
          for (const record of body?.data ?? []) cache.upsert(collection, record, 'summary');
          for (const id of body?.meta?.missing ?? []) cache.evict(collection, id);
        },
        () => {}, // a failed refetch leaves the older copy; the next ref or resync brings it up to date
      );
    }
  }

  function refetchFull(cache, ref) {
    api.get(`/api/${ref.collection}/${encodeURIComponent(ref.id)}`, { background: true }).then(
      (body) => cache.upsert(ref.collection, body?.data, 'full'),
      (error) => {
        if (error.code === 'NOT_FOUND' || error.code === 'FORBIDDEN') cache.evict(ref.collection, ref.id);
      },
    );
  }

  /** One event, from the stream (leader), the channel (follower) or a poll. */
  function handle(type, payload, id) {
    if (stopped) return;
    if (id) lastEventId = id;
    if (type === LIVE_STATE) {
      if (!leader) status.setLiveStatus({ state: payload.state });
      return;
    }
    if (type === 'change' || type === 'heartbeat') {
      confirm();
      const patch = { storeEpoch: payload.storeEpoch ?? null, storeRev: payload.storeRev ?? null };
      if (type === 'heartbeat' && payload.atIso) patch.serverOffsetMs = Date.parse(payload.atIso) - Date.now();
      status.setLiveStatus(patch);
      if (!leader && status.getLiveStatus().state !== 'live') status.setLiveStatus({ state: 'live' });
    }
    if (type === 'change') applyRefs(payload.changes);
    onEvent(type, payload);
  }

  /** The leader's event: rebroadcast to the other tabs, then applied here. */
  function dispatch(type, payload, id) {
    post({ type, data: payload, id: id || null });
    handle(type, payload, id);
  }

  function clearOutageTimers() {
    clearTimeout(downTimer);
    clearTimeout(pollTimer);
    downTimer = null;
    pollTimer = null;
  }

  function connected() {
    clearOutageTimers();
    checkedThisOutage = false;
    setState('live');
    onEvent('connect');
  }

  function disconnected() {
    if (stopped) return;
    if (status.getLiveStatus().state !== 'polling') setState('reconnecting');
    if (!downTimer && !pollTimer) downTimer = setTimeout(poll, DOWN_BEFORE_POLL_MS);
    if (!checkedThisOutage) {
      checkedThisOutage = true;
      onEvent('stream_error');
    }
  }

  function openStream() {
    const params = new URLSearchParams({ expectedUserId: userId });
    if (lastEventId) params.set('lastEventId', lastEventId);
    source = new EventSource(`/api/events?${params}`);
    source.onopen = () => connected();
    source.onerror = () => disconnected();
    for (const type of EVENT_TYPES) {
      source.addEventListener(type, (event) => {
        let payload;
        try {
          payload = JSON.parse(event.data);
        } catch {
          return; // not an event of the shared conventions
        }
        dispatch(type, payload, event.lastEventId);
      });
    }
  }

  /** The fallback poll: GET /api/changes since the held rev; a closed stream is opened again first. */
  async function poll() {
    downTimer = null;
    if (stopped) return;
    setState('polling');
    pollTimer = setTimeout(poll, POLL_EVERY_MS);
    if (source && source.readyState === 2) openStream();
    const { storeEpoch, storeRev } = status.getLiveStatus();
    const params = new URLSearchParams({ epoch: storeEpoch ?? '', sinceRev: String(storeRev ?? 0) });
    let body;
    try {
      body = await api.get(`/api/changes?${params}`, { background: true });
    } catch (error) {
      status.setClientHealth({ lastSyncError: Object.freeze({ code: error.code, status: error.status ?? 0, message: error.message, requestId: error.requestId ?? null, atIso: new Date().toISOString() }) });
      return;
    }
    if (stopped) return;
    const data = body?.data ?? {};
    confirm();
    if (data.resync) dispatch('resync', { reason: data.reason, storeEpoch: data.storeEpoch ?? null, storeRev: data.storeRev ?? null });
    else dispatch('change', { storeEpoch: data.storeEpoch, storeRev: data.storeRev, changes: data.changes ?? [] }, `${data.storeEpoch}:${data.storeRev}`);
  }

  function becomeLeader() {
    leader = true;
    status.setLiveStatus({ isLeader: true });
    openStream();
  }

  return {
    start() {
      if (BroadcastChannel) {
        channel = new BroadcastChannel(`groundline:events:${userId}`);
        channel.onmessage = (event) => {
          if (!leader && event.data && typeof event.data.type === 'string') handle(event.data.type, event.data.data, event.data.id);
        };
      }
      if (!EventSource) return;
      if (!locks) {
        becomeLeader();
        return;
      }
      lockAbort = new AbortController();
      locks
        .request(`groundline:sse:${userId}`, { signal: lockAbort.signal }, () => {
          if (stopped) return undefined;
          becomeLeader();
          // Held for the tab's life: released by stop().
          return new Promise((resolve) => {
            releaseLock = resolve;
          });
        })
        .catch(() => {}); // aborted by stop() while waiting
    },

    stop() {
      stopped = true;
      clearOutageTimers();
      source?.close();
      source = null;
      lockAbort?.abort();
      releaseLock?.();
      releaseLock = null;
      channel?.close();
      channel = null;
      leader = false;
    },
  };
}
