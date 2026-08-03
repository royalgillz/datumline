// The notification summary store (notifications design, Read API and Live
// delivery; decision G35): the bell's unread counts and latest items for the
// signed-in user, taken only from POST /api/notifications/queries/summary.
//
//   createNotificationStore({ api, userId }) -> { getSnapshot, subscribe,
//     retry, refetch, refetchSoon, dispose }
//   getSnapshot() -> { state: 'loading' | 'ready' | 'error', recipientUserId,
//     unreadCount, unreadActionCount, latest, storeRev, failure }
//
// The live client calls refetch() on every connect, reconnect and resync and
// refetchSoon() (debounced 250 ms) on each `notifications` change ref. A
// summary older than the last applied storeRev is ignored. A summary for
// another recipient is discarded and GET /api/auth/me runs, through which the
// boot moves the tab to UserSwitched when another user answers.

const SUMMARY_PATH = '/api/notifications/queries/summary';
const DEBOUNCE_MS = 250;

/**
 * @param {{ api: { get: Function, post: Function }, userId: string }} options
 */
// @spec NOTIF-LIVE-006, NOTIF-LIVE-007, NOTIF-LIVE-008, NOTIF-LIVE-009, NOTIF-LIVE-011
// @spec NOTIF-BELL-001, NOTIF-BELL-004, NOTIF-BELL-007, UI-NAV-NLIVE-001, UI-NAV-NLIVE-003, UI-NAV-NLIVE-004, UI-NAV-NLIVE-005
export function createNotificationStore({ api, userId }) {
  const listeners = new Set();
  let snapshot = Object.freeze({
    state: 'loading',
    recipientUserId: null,
    unreadCount: null,
    unreadActionCount: null,
    latest: null,
    storeRev: null,
    failure: null,
  });
  let timer = null;
  let disposed = false;

  function set(patch) {
    if (disposed) return;
    snapshot = Object.freeze({ ...snapshot, ...patch });
    for (const listener of [...listeners]) listener();
  }

  async function refetch() {
    clearTimeout(timer);
    timer = null;
    if (disposed) return;
    let body;
    try {
      body = await api.post(SUMMARY_PATH, {});
    } catch (error) {
      set({
        state: 'error',
        failure: Object.freeze({ code: error.code, status: error.status ?? 0, message: error.message, requestId: error.requestId ?? null }),
      });
      return;
    }
    const data = body?.data ?? {};
    if (data.recipientUserId !== userId) {
      // Never shown: another user's counts. The session check decides whether the browser switched users.
      api.get('/api/auth/me').catch(() => {});
      return;
    }
    const storeRev = body?.meta?.storeRev ?? null;
    if (snapshot.storeRev !== null && storeRev !== null && storeRev < snapshot.storeRev) return;
    set({
      state: 'ready',
      recipientUserId: data.recipientUserId,
      unreadCount: data.unreadCount,
      unreadActionCount: data.unreadActionCount,
      latest: data.latest ?? [],
      storeRev,
      failure: null,
    });
  }

  refetch();

  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    retry: () => refetch(),
    refetch: () => refetch(),
    /** Refetch 250 ms after the last call (a `notifications` change ref). */
    refetchSoon() {
      clearTimeout(timer);
      timer = setTimeout(refetch, DEBOUNCE_MS);
    },
    dispose() {
      disposed = true;
      clearTimeout(timer);
      listeners.clear();
    },
  };
}
