// The record of a record page and the paused banner's suffix, held per route
// hash (shell design, Router context: "Record of a record page"). A page hands
// the shell its loaded record with useRouteRecord(record) and an Insights
// route its "Figures as of ..." text with usePausedSuffix(text); both are
// cleared when the route hash changes and when the page unmounts, so a title
// or a suffix never outlives its page. Outside a RouteRecordProvider (the
// shell preview, unit tests) the hooks do nothing and the readers get null.
import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from './router.jsx';

const SetterContext = createContext(null);
const StateContext = createContext(null);

const emptyFor = (hash) => ({ hash, record: null, pausedSuffix: null });

/**
 * Holds `{ hash, record, pausedSuffix }` for the current route hash.
 * @spec UI-NAV-ROUTE-012, UI-NAV-MENU-025, RPT-VIEW-007
 */
export function RouteRecordProvider({ children }) {
  const { hash } = useRouter().location;
  const currentHash = useRef(hash);
  currentHash.current = hash;
  const [state, setState] = useState(() => emptyFor(hash));

  // A value set for a hash that is no longer current is ignored; a new hash starts empty.
  const set = useMemo(
    () => (field, value, ownerHash) => {
      if (ownerHash !== currentHash.current) return;
      setState((prev) => {
        const base = prev.hash === ownerHash ? prev : emptyFor(ownerHash);
        return base[field] === value && base === prev ? prev : { ...base, [field]: value };
      });
    },
    [],
  );
  const current = state.hash === hash ? state : emptyFor(hash);

  return (
    <SetterContext.Provider value={set}>
      <StateContext.Provider value={current}>{children}</StateContext.Provider>
    </SetterContext.Provider>
  );
}

function useHashValue(field, value) {
  const set = useContext(SetterContext);
  const { hash } = useRouter().location;
  useEffect(() => {
    if (!set) return undefined;
    set(field, value ?? null, hash);
    return () => set(field, null, hash);
  }, [set, field, value, hash]);
}

/** A record page hands the shell its loaded record (null until loaded). Pass a stable object. */
export function useRouteRecord(record) {
  useHashValue('record', record);
}

/** The record the current route's page handed over, or null. */
export function useCurrentRouteRecord() {
  return useContext(StateContext)?.record ?? null;
}

/** An Insights route hands the shell its "Figures as of {time with zone}." text (null while no figures show). */
export function usePausedSuffix(text) {
  useHashValue('pausedSuffix', text);
}

/** The current route's paused-banner suffix, or null. */
export function useCurrentPausedSuffix() {
  return useContext(StateContext)?.pausedSuffix ?? null;
}
