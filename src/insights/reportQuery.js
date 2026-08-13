// The client side of a reporting query (reporting design, Computation and
// Delivery): one POST /api/reports/queries/<name> per body, refetched on a
// live `change` ref for a collection the reports read (debounced to 2 s), at
// the result's meta.nextChangeAtIso (never sooner than 60 s after the previous
// fetch) and after a `resync`. Reads go through boot.post, outside boot.cache,
// whose POST queries are a fixed map; this hook keeps its own load status in
// DATA's shape `{ state: 'loading' | 'loaded' | 'failed', lastLoadedAtIso,
// lastFailure }`.
import { useCallback, useEffect, useRef, useState } from 'react';
import { useShellBoot } from '../shell/NotificationBell.jsx';

/** The collections whose change refs refetch a report. */
export const REPORT_COLLECTIONS = Object.freeze([
  'evaluations',
  'recurrenceCases',
  'users',
  'programCalendars',
  'rubrics',
  'careNavigators',
  'programs',
  'settings',
]);
export const REFETCH_DEBOUNCE_MS = 2000;
export const MIN_REFETCH_GAP_MS = 60000;

const INITIAL = Object.freeze({
  data: undefined,
  meta: undefined,
  error: null,
  refreshing: false,
  status: Object.freeze({ state: 'loading', lastLoadedAtIso: null, lastFailure: null }),
});

function failureOf(error) {
  return Object.freeze({
    code: error?.code ?? 'UNKNOWN',
    status: error?.status ?? 0,
    message: error?.message ?? 'Something went wrong.',
    requestId: error?.requestId ?? error?.details?.requestId ?? null,
    atIso: new Date().toISOString(),
  });
}

/**
 * `{ data, meta, status, error, refreshing, refetch }` for one reporting
 * query. `data` and `meta` are the last 200's, kept while a refresh runs
 * (`refreshing` true); `error` is the ApiError of a failed first load.
 * @spec RPT-CALC-008, RPT-CALC-009, RPT-CALC-010, UI-NAV-LIVE-005
 */
export function useReportQuery(queryName, body, { enabled = true } = {}) {
  const { boot, snapshot } = useShellBoot();
  const bodyKey = JSON.stringify(body ?? {});
  const [result, setResult] = useState(INITIAL);

  const latest = useRef(null);
  latest.current = { boot, queryName, bodyKey, enabled };
  const seq = useRef(0);
  const mounted = useRef(true);
  const pending = useRef(false); // a fetch asked for while the workspace was not Ready
  const lastFetchAt = useRef(0);
  const debounceTimer = useRef(null);
  const nextTimer = useRef(null);

  const run = useCallback(async () => {
    const { boot: b, queryName: name, bodyKey: key, enabled: on } = latest.current;
    if (!b || !on || !mounted.current) return;
    if (b.getSnapshot?.().state !== 'ready') {
      pending.current = true;
      return;
    }
    pending.current = false;
    clearTimeout(debounceTimer.current);
    clearTimeout(nextTimer.current);
    const id = ++seq.current;
    lastFetchAt.current = Date.now();
    setResult((prev) => (prev.data === undefined ? { ...prev, status: { ...prev.status, state: 'loading' } } : { ...prev, refreshing: true }));
    try {
      const response = await b.post(`/api/reports/queries/${name}`, JSON.parse(key));
      if (!mounted.current || id !== seq.current) return;
      setResult({
        data: response?.data,
        meta: response?.meta,
        error: null,
        refreshing: false,
        status: Object.freeze({ state: 'loaded', lastLoadedAtIso: new Date().toISOString(), lastFailure: null }),
      });
      const nextIso = response?.meta?.nextChangeAtIso;
      const nextMs = nextIso ? Date.parse(nextIso) : Number.NaN;
      if (Number.isFinite(nextMs)) {
        const at = Math.max(nextMs, lastFetchAt.current + MIN_REFETCH_GAP_MS);
        nextTimer.current = setTimeout(() => run(), Math.max(0, at - Date.now()));
      }
    } catch (error) {
      if (!mounted.current || id !== seq.current) return;
      if (error?.code === 'NOT_READY') {
        // The workspace left Ready between the check and the request: fetch once it is back.
        pending.current = true;
        setResult((prev) => ({ ...prev, refreshing: false }));
        return;
      }
      setResult((prev) => ({
        ...prev,
        refreshing: false,
        error: prev.data === undefined ? error : null,
        status: Object.freeze({ state: 'failed', lastLoadedAtIso: prev.status.lastLoadedAtIso, lastFailure: failureOf(error) }),
      }));
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      clearTimeout(debounceTimer.current);
      clearTimeout(nextTimer.current);
    };
  }, []);

  // Mount, and every change of query, body or enabled.
  useEffect(() => {
    if (enabled) run();
  }, [boot, queryName, bodyKey, enabled, run]);

  // A fetch asked for outside Ready runs once the workspace is Ready again.
  const ready = snapshot?.state === 'ready';
  useEffect(() => {
    if (ready && pending.current) run();
  }, [ready, run]);

  useEffect(() => {
    if (!boot?.onLiveEvent) return undefined;
    return boot.onLiveEvent((type, payload) => {
      // `reload` is the paused banner's Reload data (UI-NAV-LIVE-005).
      if (type === 'resync' || type === 'reload') {
        run();
      } else if (type === 'change' && (payload?.changes ?? []).some((ref) => REPORT_COLLECTIONS.includes(ref?.collection))) {
        clearTimeout(debounceTimer.current);
        debounceTimer.current = setTimeout(() => run(), REFETCH_DEBOUNCE_MS);
      }
    });
  }, [boot, run]);

  const refetch = useCallback(() => run(), [run]);
  return { ...result, refetch };
}
